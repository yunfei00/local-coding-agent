"""Workspace and acceptance services for tasks executed by Electron's OpenCode runtime."""
import asyncio
import json
import math
import os
from pathlib import Path
import re
import time

from agent.core.diagnostics import redact_text
from agent.core.gui_verification import discover_gui, run_gui, observe_pixels
from agent.core.verification import VerificationEngine, acceptance_changes, acceptance_snapshot, discover_commands
from agent.llm.base import ToolCall, ProviderError
from agent.server.protocol import envelope, new_id
from agent.core.budget import BudgetExceeded, BudgetGuard, check_api_scope
from agent.core.presentation_check import check_decks, deck_snapshot, fingerprints, requests_deck


async def capture_workspace_changes(service, ws, project, thread_id, payload, *, before):
    from agent.core.project_files import private_name
    from agent.core.unified_runtime import changed_since_snapshot, workspace_snapshot

    turn, task_id = payload.get("turn"), payload.get("task_id")
    if not isinstance(turn, str) or not re.fullmatch(r"turn_[a-zA-Z0-9_-]{1,100}", turn):
        raise ValueError("Invalid OpenCode turn for file changes")
    scope = (project.id, thread_id, turn, task_id)
    if before:
        service.external_change_baselines.pop(ws, None)
        view = project
        if task_id:
            task = service.runtime.get(task_id)
            if task["thread_id"] != thread_id or task.get("status") != "executing":
                raise ValueError("Task workspace does not belong to the current execution")
            view = await managed_workspace(service, task, project)
        root = view.workspace.root
    else:
        saved = service.external_change_baselines.get(ws)
        if not saved or saved[0] != scope:
            return {"available": False}
        _, root, baseline = service.external_change_baselines.pop(ws)
    if not root.is_dir():
        return {"available": False}
    try:
        current = await asyncio.wait_for(asyncio.to_thread(workspace_snapshot, root, include_deliverables=True), timeout=3)
    except (OSError, TimeoutError, ValueError):
        return {"available": False}
    if before:
        service.external_change_baselines[ws] = (scope, root, current)
        return {"available": True}

    marker = ".lca-snapshot-incomplete"
    secrets = tuple(s for s in service.server._exact_secrets() if len(s) >= 8)
    files = []
    for name in sorted(changed_since_snapshot(baseline, current)):
        if name == marker or len(name) > 512 or any(private_name(part) for part in Path(name).parts):
            continue
        if any(secret in name for secret in secrets):
            continue
        kind = "added" if name not in baseline else "deleted" if name not in current else "modified"
        files.append({"path": name, "kind": kind})
    result = {"available": True, "files": files[:60], "total": len(files),
              "limited": marker in baseline or marker in current or len(files) > 60}
    # A chat turn may produce a deck via Shell, without any native edit event.
    if not task_id:
        names = [f["path"] for f in files if f["kind"] != "deleted" and f["path"].lower().endswith(".pptx")
                 and not Path(f["path"]).name.startswith("~$")]
        if not names and requests_deck(str(payload.get("goal",""))):
            result["presentation"] = {"ok":False,"summary":"未能确认工作区中生成了 PPTX，请核对交付路径"}
        if names:
            try:
                decks = await asyncio.to_thread(deck_snapshot, root)
                if not all(name in decks for name in names):
                    raise ValueError("Missing output")
                result["presentation"] = (await asyncio.to_thread(check_decks, root, {}, {n:decks[n] for n in names}))[0]
            except (ValueError, OSError):
                result["presentation"] = {"ok":False,"summary":"无法核实 PPTX 交付文件"}
    return result


async def prepare_task(service, ws, project, thread_id, payload):
    runtime = service.runtime
    task_id = payload.get("task_id")
    if task_id:
        task = runtime.get(task_id)
        if task["thread_id"] != thread_id or Path(task["source"]).resolve() != project.workspace.root:
            raise ValueError("Task belongs to another workspace")
        if task.get("cleanup_error"):
            raise ValueError("Owned process cleanup is unconfirmed; inspect diagnostics before recovery")
        if payload.get("confirm_workspace") is not True:
            raise ValueError("Confirm workspace recovery before continuing")
        if task["status"] not in {"pending", "paused", "failed", "cancelled", "awaiting_approval", "completed"}:
            raise ValueError("Task is active")
    else:
        from agent.llm.router import apply_config_overrides, validate_config
        goal = str(payload.get("goal", "")).strip()
        if not 1 <= len(goal) <= 16000:
            raise ValueError("Task goal must contain 1..16000 characters")
        defaults = service.settings()
        config = (validate_config(payload["config"]) if "config" in payload
                  else apply_config_overrides(defaults, payload.get("config_overrides", {})))
        task = runtime.create(thread_id, goal, config, str(project.workspace.root))
        task_id = task["id"]
        task["global_budget"] = defaults["budget"]

    if task["config"]["strategy"] == "local-only" or payload.get("local_only") is True:
        task["opencode_local_only"] = True
    task["engine"] = "opencode"
    runtime.save(task)
    owner = new_id("opencode_worktree")
    try:
        if not task["workspace"]:
            result = await service.server._authorize_tool(
                ws, project=project, call=ToolCall("git_worktree_create", {
                    "task_name": "task-" + task_id[:12], "branch": "lca/task-" + task_id[:12],
                }), call_id=owner, thread_id=thread_id, turn_id=owner,
                user_prompt="Create an isolated task worktree. " + task["goal"],
            )
            if not result.get("ok"):
                raise ValueError("Managed worktree unavailable or approval denied")
            task.update(workspace=result["data"]["path"], branch=result["data"]["branch"])
            runtime.save(task)
        view = await managed_workspace(service, task, project)
        level = task["config"].get("verification_level", "auto")
        if level in {"none", "manual", "basic"}:
            task["resolved_verification_commands"] = []
            task["resolved_gui_verification"] = None
        elif "resolved_verification_commands" not in task:
            task["resolved_verification_commands"] = discover_commands(view.workspace.root, task["config"]["verification_commands"])
        if "deck_baseline" not in task:
            task["deck_baseline"] = fingerprints(await asyncio.to_thread(deck_snapshot, view.workspace.root))
        if "acceptance_baseline" not in task:
            task["acceptance_baseline"] = acceptance_snapshot(view.workspace.root)
        if "resolved_gui_verification" not in task:
            task["resolved_gui_verification"] = discover_gui(view.workspace.root, task["config"].get("gui_verification"))
        if not task["planned"]:
            runtime.replace_unstarted_steps(task_id, [{"description": task["goal"][:4000]}])
            task["planned"] = True
        task["attempts"] += 1
        runtime.save(task)
        if task["status"] not in {"pending", "paused"}:
            runtime.transition(task_id, "paused", "用户已确认恢复工作区")
        return runtime.transition(task_id, "executing", "由 OpenCode 执行隔离工作区任务", report={})
    except (ValueError, OSError, TimeoutError):
        if runtime.get(task_id)["status"] == "pending":
            runtime.transition(task_id, "paused", "工作区准备未完成")
        raise
    finally:
        service.server.approvals.finish_turn(owner)


async def managed_workspace(service, task, project):
    view = service.task_project(task, project)
    listing = await project.tools.execute("git_worktree_list", {})
    if not listing.ok or not any(row.get("managed") and Path(row["path"]).resolve() == view.workspace.root
                                 for row in listing.data.get("worktrees", [])):
        raise ValueError("Task directory is not a managed worktree of the project")
    return view


def has_unmetered_approval(proof, project_id, profile_id, scopes):
    if proof is None:
        return False
    directory = os.getenv("LCA_DESKTOP_DATA_DIR")
    match = re.fullmatch(r"([A-Za-z0-9_-]{1,128}):([A-Za-z0-9_-]{1,100}):(foreground|website|draft):[a-f0-9]{64}", proof) if isinstance(proof, str) else None
    if not directory or not match or match[1] != project_id or match[2] != profile_id or match[3] not in scopes:
        raise ValueError("在线不限额授权已撤销")
    try:
        root = Path(directory)
        settings = json.loads((root / "agent-execution-settings.json").read_text(encoding="utf-8"))
        keys = json.loads((root / "agent-online-execution-approvals.json").read_text(encoding="utf-8"))
        if isinstance(settings, dict) and settings.get("mode") == "unlimited-online" and isinstance(keys, list) and proof in keys:
            return True
    except (OSError, ValueError):
        pass
    raise ValueError("在线不限额授权已撤销")


def account_foreground_tokens_only(payload, background_owner):
    if background_owner or payload.get("foreground") is not True:
        return False
    directory = os.getenv("LCA_DESKTOP_DATA_DIR")
    if not directory:
        return False
    try:
        policy = json.loads((Path(directory) / "agent-execution-settings.json").read_text(encoding="utf-8"))
    except FileNotFoundError:
        return True  # Same foreground default as the desktop execution settings.
    except (OSError, ValueError):
        return False
    return isinstance(policy, dict) and policy.get("mode") in {"unlimited", "unlimited-online"}


def reserve_online_request(service, thread_id, payload, *, background_owner=None):
    """Persist a conservative online reservation before the gateway dispatches."""
    runtime = service.runtime
    saved = service.settings()["budget"]
    task_id = payload.get("task_id")
    scopes = ("website",) if background_owner else ("foreground",) if task_id else ("foreground", "draft")
    unmetered = has_unmetered_approval(payload.get("approval"), payload.get("project_id"), payload.get("profile_id"), scopes)
    if background_owner:
        owner, limits, global_limits = background_owner, saved, saved
    elif task_id:
        task = runtime.get(task_id)
        if task["thread_id"] != thread_id or task.get("engine") != "opencode" or task["status"] != "executing":
            raise ValueError("Online reservation requires an active owned task")
        limits = task["config"]["budget"]
        global_limits = task.get("global_budget", saved)
        owner = task_id
        elapsed = task["elapsed_seconds"] + max(0, time.time() - task["active_since"])
        if not unmetered and elapsed >= limits["task_seconds"]:
            raise BudgetExceeded("Task execution time exhausted")
    else:
        turn = payload.get("turn_id", "")
        if not isinstance(turn, str) or not turn.startswith("turn_") or len(turn) != 37:
            raise ValueError("Invalid turn owner")
        owner, limits, global_limits = thread_id + ":" + turn, saved, saved
    profile_id = payload.get("profile_id")
    catalog = service.catalog().load()
    profile = next((row for row in catalog["profiles"] if row["model_profile_id"] == profile_id), None)
    connection = next((row for row in catalog["connections"] if profile and row["connection_id"] == profile["connection_id"]), None)
    if not connection or not connection["enabled"] or connection["provider_type"] != "openai_compatible":
        raise ValueError("Selected online connection is no longer enabled")
    input_bytes, output = payload.get("input_bytes"), payload.get("max_output")
    if type(input_bytes) is not int or not 1 <= input_bytes <= 32 * 1024 * 1024 or type(output) is not int or not 1 <= output <= 262144:
        raise ValueError("Invalid online reservation")
    pricing = profile.get("pricing") or {}
    if not unmetered and (limits["api_cost"] is not None or global_limits["global_api_cost"] is not None) and (
        pricing.get("input_price") is None or pricing.get("output_price") is None
    ):
        raise BudgetExceeded("Cost cap requires configured input and output prices")
    input_tokens = input_bytes + 256
    tokens = input_tokens + output
    cost = (input_tokens * (pricing.get("input_price") or 0) + output * (pricing.get("output_price") or 0)) / 1_000_000
    if not math.isfinite(cost):
        raise BudgetExceeded("Configured prices overflow the request cost estimate")
    db = runtime.db
    db.execute("""CREATE TABLE IF NOT EXISTS opencode_model_reservations
        (id TEXT PRIMARY KEY, owner TEXT NOT NULL, reserved_tokens INTEGER NOT NULL, reserved_cost REAL NOT NULL)""")
    db.execute("BEGIN IMMEDIATE")
    try:
        if not unmetered:
            enforce_tokens = not account_foreground_tokens_only(payload, background_owner)
            check_api_scope(scope="task", caps=limits, used=runtime.usage(owner), tokens=tokens, cost=cost, context={},
                            enforce_token_cap=enforce_tokens)
            check_api_scope(scope="global", caps=global_limits, used=runtime.usage(), tokens=tokens, cost=cost, context={},
                            enforce_token_cap=enforce_tokens)
        db.execute("INSERT INTO opencode_model_reservations VALUES(?,?,?,?)", (new_id("oc_req"), owner, tokens, cost))
        db.commit()
    except BaseException:
        db.rollback()
        raise


def observer_profile(service, task):
    gui = task.get("resolved_gui_verification")
    if not gui:
        return None
    config = {**task["config"], "gui_verification": gui}
    if task.get("opencode_local_only"):
        config["strategy"] = "local-only"
    return service.vision_binding(config)


async def observe_task_image(service, task, profile, message, notify):
    """One bound, tool-free observation. The OpenCode session remains the only executor."""
    from agent.llm.router import ModelRouter, RoutedProvider
    from agent.core.model_routing import require_allowed
    if not message or not profile or profile != observer_profile(service, task):
        raise ProviderError("VISION_IMAGE_MISSING", "截图或视觉模型绑定不可用")
    require_allowed(profile["model"])
    raw = service.make_provider({}, profile["route"], profile)
    budget = BudgetGuard(service.runtime, task["id"], task.get("global_budget") or service.settings()["budget"])
    router = ModelRouter(task["config"], lambda route, selected: service.make_provider({}, route, selected),
                         budget, notify, retry_attempts=1)
    observer = RoutedProvider(raw, profile["model"], "vision-observer", profile["route"], profile, router)
    observation = await observe_pixels(observer, message, notify, repair=False)
    return {field:[redact_text(value, exact_secrets=service.server._exact_secrets(), max_chars=1000)
                   for value in values] for field,values in observation.items()}


async def finish_task(service, ws, project, thread_id, payload):
    runtime = service.runtime
    task = runtime.get(payload["task_id"])
    task_id = task["id"]
    if task["thread_id"] != thread_id or task.get("engine") != "opencode" or task["status"] != "executing":
        raise ValueError("OpenCode task execution state does not match")
    outcome = payload.get("outcome")
    if outcome == "cleanup_failed":
        return _cleanup_failed(runtime, task_id, "native")
    if outcome != "succeeded":
        status = "cancelled" if outcome == "cancelled" else "paused"
        reason = payload.get("interruption_reason")
        if status == "paused" and isinstance(reason, str) and reason.strip():
            return runtime.transition(task_id, status, redact_text(reason, exact_secrets=service.server._exact_secrets(), max_chars=500))
        return runtime.transition(task_id, status, "OpenCode 执行未完成，保留工作区")
    level = task["config"].get("verification_level", "auto")
    if level in {"none", "manual"}:
        reason = "等待人工验收，未执行自动验证" if level == "manual" else "已按设置关闭自动验证，结果未验证"
        return runtime.transition(task_id, "paused", reason, verification=[], report={
            "passed":False, "verified":False, "level":level, "tests":[], "gui_verification":"NOT RUN", "review":reason})
    runtime.transition(task_id, "verifying", "执行独立验收命令")
    running = asyncio.current_task()
    assert running is not None
    service.external_verifications[task_id] = (running, None)
    owner = new_id("opencode_verify")
    view = None
    completion = None
    try:
        view = await managed_workspace(service, task, project)
        changed = acceptance_changes(view.workspace.root, task.get("acceptance_baseline", {}))
        if changed:
            raise _AcceptanceChanged

        vision = observer_profile(service, task)
        async def execute(name, arguments, **options):
            if name == "desktop_screenshot" and arguments.get("share_with_model") and vision:
                connection = vision["_connection"]
                options.update(supports_vision=True, desktop_destination={
                    "model_id":vision["model"], "connection":connection["display_name"], "url":connection["base_url"]})
            return await service.server._authorize_tool(
                ws, project=view, call=ToolCall(name, arguments), call_id=new_id("verification"),
                thread_id=thread_id, turn_id=owner, user_prompt=task["goal"], autonomous=True, **options,
            )

        verifier = VerificationEngine(service.server.store.data_dir / "verification" / task_id, execute,
                                      task["config"]["budget"]["verification_seconds"])
        before = await service.workspace_fingerprint(view)
        commands = task["resolved_verification_commands"]
        # Keep approval waits and the actual commands inside the desktop's
        # independent verification envelope, with headroom for final cleanup.
        async with asyncio.timeout(max(1,len(commands)) * (verifier.timeout + 300)):
            results = await verifier.run(commands) if commands else []
        if level == "basic":
            results.extend(await basic_checks(view.workspace))
        decks = await asyncio.to_thread(deck_snapshot, view.workspace.root)
        results.extend(await asyncio.to_thread(check_decks, view.workspace.root, task.get("deck_baseline", {}), decks, task["goal"]))
        gui_result = None
        gui = task.get("resolved_gui_verification")
        if not results and not gui:
            results = await verifier.run([])
        if gui and all(row["ok"] for row in results):
            async def notify(kind, data):
                await ws.send_json(envelope(kind, data, thread_id=thread_id, turn_id=owner))

            async def observe(message):
                return await observe_task_image(service, task, vision, message, notify)

            gui_result = await run_gui(gui, execute, view.tools, owner, observe=observe if vision else None, notify=notify)
            results.append(gui_result)
            for evidence in gui_result.get("evidence", []):
                for field in ("stdout", "stderr", "summary"):
                    if field in evidence:
                        evidence[field] = redact_text(evidence[field], exact_secrets=service.server._exact_secrets(), max_chars=5000)
        for row in results:
            for field in ("summary", "stdout", "stderr"):
                if field in row:
                    row[field] = redact_text(row[field], exact_secrets=service.server._exact_secrets(), max_chars=5000)
        snapshot = await service.workspace_fingerprint(view)
        diff = await view.tools.execute("git_diff", {})
        if decks != await asyncio.to_thread(deck_snapshot, view.workspace.root):
            results.append({"command":"PPTX structure","ok":False,"category":"assertion","summary":"验收期间演示文稿已更改"})
        passed = bool(results) and all(row["ok"] for row in results) and diff.ok and before == snapshot
        reason = next((row.get("summary") for row in results if not row["ok"] and row.get("command")=="PPTX structure"), None)
        report = {"passed": passed, "level":level, "deck_fingerprints":fingerprints(decks),
                  "tests": results, "diff": redact_text(diff.stdout, exact_secrets=service.server._exact_secrets()),
                  "workspace_fingerprint": snapshot, "gui_verification": ("PASS" if gui_result["ok"] else "FAIL") if gui_result else "NOT RUN",
                  "review": "独立验收通过，等待审阅 Diff" if passed else reason or "独立验收未通过"}
        completion = ("awaiting_approval" if passed else "paused", report["review"],
                      {"verification":results, "report":report})
    except _AcceptanceChanged:
        completion = ("paused", "现有验收契约已修改，等待审阅", {})
    except asyncio.CancelledError:
        _, status = service.external_verifications[task_id]
        completion = (status or "paused", "独立验收已停止，工作区保留", {})
    except TimeoutError:
        completion = ("paused", "独立验收命令或审批等待超时，工作区已保留", {})
    except (ValueError, OSError):
        completion = ("paused", "独立验收无法完成", {})
    finally:
        failures = []
        try:
            if view:
                for resource, close in (("desktop", view.tools.desktop.close_owner),
                                        ("processes", view.tools.processes.close_owner)):
                    try:
                        await close(owner)
                    except (Exception, asyncio.CancelledError):
                        failures.append(resource)
            if failures:
                completion = None
                _cleanup_failed(runtime, task_id, "verification:" + ",".join(failures))
        finally:
            service.external_verifications.pop(task_id, None)
            service.server.approvals.finish_turn(owner)
    if failures:
        return runtime.get(task_id)
    if completion is None:
        raise RuntimeError("Verification did not produce a completion result")
    status, reason, updates = completion
    return runtime.transition(task_id, status, reason, **updates)


class _AcceptanceChanged(Exception):
    pass


async def basic_checks(workspace):
    """Parse changed Python/JSON without importing the project or running scripts."""
    import ast
    from agent.tools.git import _git
    paths = set()
    for args in (("diff","--name-only","--diff-filter=ACMR","-z","HEAD"),
                 ("ls-files","--others","--exclude-standard","-z")):
        code, names, _ = await _git(workspace, *args)
        if code:
            raise ValueError("Cannot enumerate changes")
        paths.update(n for n in names.split("\0") if n.lower().endswith((".py", ".json")))
    if not paths:
        return []
    result = {"command":"Python / JSON syntax", "duration_ms":0}
    try:
        for name in sorted(paths):
            path = workspace.resolve(name, must_exist=True)
            if path.stat().st_size > 2*1024*1024:
                raise ValueError("File too large")
            text = path.read_text(encoding="utf-8-sig")
            (ast.parse if name.lower().endswith(".py") else json.loads)(text)
    except (ValueError, SyntaxError, RecursionError, OSError):
        return [{**result, "ok":False, "category":"configuration","summary":"Python / JSON 语法检查未通过或文件过大"}]
    return [{**result, "ok":True, "category":"passed","summary":f"{len(paths)} 个文件通过语法检查，未运行项目测试"}]


def _cleanup_failed(runtime, task_id, stage):
    error = {"code":"PROCESS_CLEANUP_FAILED", "stage":stage}
    return runtime.transition(task_id, "paused", "无法确认进程清理，保留工作区与所有权；请检查诊断",
                              cleanup_error=error, last_error=error)
