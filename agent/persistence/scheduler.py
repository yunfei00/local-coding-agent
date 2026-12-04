"""SQLite records and calendar rules for the desktop task scheduler."""
from __future__ import annotations

import re
import sqlite3
import json
import hashlib
import os
from contextlib import contextmanager
from datetime import date, datetime, time, timedelta, timezone
from uuid import uuid4
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

SCHEMA = """
CREATE TABLE IF NOT EXISTS scheduled_tasks (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    kind TEXT NOT NULL CHECK(kind IN ('reminder','smart','program')),
    project_id TEXT,
    profile_id TEXT,
    body TEXT NOT NULL,
    target_file TEXT NOT NULL DEFAULT '',
    expected TEXT NOT NULL DEFAULT '',
    rule TEXT NOT NULL,
    zone TEXT NOT NULL,
    enabled INTEGER NOT NULL,
    next_run_at INTEGER,
    missed TEXT NOT NULL,
    retries INTEGER NOT NULL,
    timeout INTEGER NOT NULL,
    revision INTEGER NOT NULL DEFAULT 1,
    deleted INTEGER NOT NULL DEFAULT 0,
    options TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS scheduled_tasks_due ON scheduled_tasks(enabled, next_run_at);
CREATE TABLE IF NOT EXISTS scheduled_grants (
    task_id TEXT NOT NULL REFERENCES scheduled_tasks(id),
    revision INTEGER NOT NULL,
    fingerprint TEXT NOT NULL,
    granted_at INTEGER NOT NULL,
    revoked_at INTEGER,
    PRIMARY KEY(task_id, revision)
);
CREATE TABLE IF NOT EXISTS scheduled_runs (
    id TEXT PRIMARY KEY,
    task_id TEXT NOT NULL REFERENCES scheduled_tasks(id),
    scheduled_at INTEGER,
    queued_at INTEGER NOT NULL,
    started_at INTEGER,
    finished_at INTEGER,
    retry_at INTEGER,
    state TEXT NOT NULL,
    attempt INTEGER NOT NULL DEFAULT 0,
    revision INTEGER NOT NULL,
    model TEXT,
    code TEXT,
    result TEXT,
    thread_id TEXT,
    details TEXT,
    UNIQUE(task_id, scheduled_at)
);
CREATE INDEX IF NOT EXISTS scheduled_runs_queue ON scheduled_runs(state, queued_at);
CREATE INDEX IF NOT EXISTS scheduled_runs_history ON scheduled_runs(task_id, queued_at DESC);
CREATE TABLE IF NOT EXISTS scheduled_workflow_checkpoints (
    task_id TEXT NOT NULL REFERENCES scheduled_tasks(id),
    revision INTEGER NOT NULL,
    value TEXT NOT NULL,
    PRIMARY KEY(task_id, revision)
);
CREATE TABLE IF NOT EXISTS scheduled_workflow_budget (
    task_id TEXT NOT NULL REFERENCES scheduled_tasks(id),
    revision INTEGER NOT NULL,
    sha256 TEXT NOT NULL,
    calls INTEGER NOT NULL,
    tokens INTEGER NOT NULL,
    PRIMARY KEY(task_id, revision, sha256)
);
CREATE TABLE IF NOT EXISTS scheduled_workflow_steps (
    task_id TEXT NOT NULL REFERENCES scheduled_tasks(id),
    revision INTEGER NOT NULL,
    sha256 TEXT NOT NULL,
    step_id TEXT NOT NULL,
    owner TEXT NOT NULL,
    state TEXT NOT NULL,
    evidence TEXT,
    PRIMARY KEY(task_id, revision, sha256, step_id)
);
"""


def zone_info(zone: str) -> ZoneInfo:
    if not isinstance(zone, str) or len(zone) > 100:
        raise ValueError("无效 IANA 时区")
    try:
        return ZoneInfo(zone)
    except (ZoneInfoNotFoundError, ValueError) as exc:
        raise ValueError("无效 IANA 时区") from exc


def validate_rule(rule: dict) -> dict:
    if not isinstance(rule, dict):
        raise ValueError("无效时间规则")
    kind = rule.get("type")
    if kind in ("once", "interval"):
        anchor = rule.get("at")
        if type(anchor) is not int or not 0 <= anchor <= 4_102_444_800_000:
            raise ValueError("无效 UTC 时间")
        if kind == "once":
            return {"type": kind, "at": anchor}
        minutes = rule.get("minutes")
        if type(minutes) is not int or not 1 <= minutes <= 10_080:
            raise ValueError("间隔须在 1 到 10080 分钟之间")
        return {"type": kind, "at": anchor, "minutes": minutes}
    clock = rule.get("time")
    if kind not in ("daily", "weekly", "weekdays") or not isinstance(clock, str) or not re.fullmatch(r"(?:[01][0-9]|2[0-3]):[0-5][0-9]", clock):
        raise ValueError("无效本地时间规则")
    days = rule.get("days", [])
    if kind == "weekly" and (not isinstance(days, list) or not days or len(days) > 7 or any(type(x) is not int or not 0 <= x <= 6 for x in days)):
        raise ValueError("至少选择一个有效星期")
    exclude = rule.get("exclude", [])
    if not isinstance(exclude, list) or len(exclude) > 366:
        raise ValueError("排除日期过多")
    for value in exclude:
        if not isinstance(value, str) or not re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", value):
            raise ValueError("无效排除日期")
        date.fromisoformat(value)
    return {"type": kind, "time": clock, "days": sorted(set(days)) if kind == "weekly" else [], "exclude": sorted(set(exclude))}


def next_after(rule: dict, zone: str, after: int) -> int | None:
    """Compute a strictly later occurrence. DST gaps skip; folds use the first instant."""
    kind = rule["type"]
    if kind == "once":
        return rule["at"] if rule["at"] > after else None
    if kind == "interval":
        period = rule["minutes"] * 60_000
        return rule["at"] + max(0, (after - rule["at"]) // period + 1) * period
    tz = zone_info(zone)
    day = datetime.fromtimestamp(after / 1000, timezone.utc).astimezone(tz).date()
    clock = time.fromisoformat(rule["time"])
    excluded = set(rule["exclude"])
    days = range(7) if kind == "daily" else range(5) if kind == "weekdays" else rule["days"]
    for offset in range(370 * 7):
        candidate = day + timedelta(days=offset)
        if candidate.weekday() not in days or candidate.isoformat() in excluded:
            continue
        wall = datetime.combine(candidate, clock)
        aware = wall.replace(tzinfo=tz, fold=0)
        utc = aware.astimezone(timezone.utc)
        if utc.astimezone(tz).replace(tzinfo=None) != wall:
            continue
        stamp = int(utc.timestamp() * 1000)
        if stamp > after:
            return stamp
    raise ValueError("找不到有效的下一次执行时间")


def migrate(connection: sqlite3.Connection) -> None:
    columns = {row[1] for row in connection.execute("PRAGMA table_info(scheduled_tasks)")}
    if columns and "options" not in columns:
        # The old CHECK declaration is immutable. Replace only the parent table
        # while preserving task IDs, grants and run history.
        create = SCHEMA.split("CREATE INDEX", 1)[0].replace("scheduled_tasks", "scheduled_tasks_new")
        connection.commit()
        connection.execute("PRAGMA foreign_keys=OFF")
        try:
            with connection:
                connection.execute("BEGIN IMMEDIATE")
                connection.execute(create)
                names = ",".join(row[1] for row in connection.execute("PRAGMA table_info(scheduled_tasks)"))
                connection.execute(f"INSERT INTO scheduled_tasks_new({names}) SELECT {names} FROM scheduled_tasks")
                connection.execute("DROP TABLE scheduled_tasks")
                connection.execute("ALTER TABLE scheduled_tasks_new RENAME TO scheduled_tasks")
                connection.execute("ALTER TABLE scheduled_runs ADD COLUMN details TEXT")
                if connection.execute("PRAGMA foreign_key_check").fetchone():
                    raise ValueError("调度迁移后的关联检查失败")
        finally:
            connection.execute("PRAGMA foreign_keys=ON")
    connection.executescript(SCHEMA)


GRACE_MS = 60_000
LIVE_STATES = ("queued", "running", "retry_wait")
TERMINAL_STATES = {"succeeded", "partial", "failed", "cancelled", "interrupted", "skipped", "waiting_approval"}

def valid_relative(value, *, root=False):
    return isinstance(value,str) and (root and value=="." or
        len(value)<=500 and all(part not in ("",".","..") for part in value.split("/")) and
        not re.search(r'[:\\*?<>|"\x00-\x1f]',value))


def smart_options(raw):
    if not isinstance(raw,dict):
        raise ValueError("无效智能任务授权")
    reads=raw.get("read_paths", [])
    skills=raw.get("skills",[])
    mcp=raw.get("mcp_actions",[])
    output=raw.get("report_dir","")
    git=raw.get("include_git",False)
    if not isinstance(reads,list) or len(reads)>20 or any(not valid_relative(p,root=True) for p in reads):
        raise ValueError("读取范围需要工程内相对路径，最多 20 项")
    if not isinstance(skills,list) or len(skills)>20 or any(not isinstance(s,str) or not re.fullmatch(r"[a-zA-Z0-9_-]{1,96}",s) for s in skills):
        raise ValueError("无效的已授权 Skills")
    if not isinstance(mcp,list) or len(mcp)>20 or any(not isinstance(s,str) or not re.fullmatch(r"mcp_[a-zA-Z0-9_-]{1,160}",s) for s in mcp):
        raise ValueError("无效的 MCP 工具授权")
    if output and not valid_relative(output,root=True) or not isinstance(output,str) or type(git) is not bool:
        raise ValueError("报告目录必须在工程内")
    result = {"read_paths":list(dict.fromkeys(reads)),"report_dir":output,"include_git":git,"skills":list(dict.fromkeys(skills)),
              "mcp_actions":list(dict.fromkeys(mcp))}
    native = raw.get("native_skill")
    if native is not None:
        if (not isinstance(native, dict) or set(native) != {"name","scope","digest","parameters"} or
                not isinstance(native["name"], str) or native["name"] not in skills or native["scope"] not in ("global","project") or
                not isinstance(native["digest"], str) or not re.fullmatch(r"[a-f0-9]{64}", native["digest"]) or
                not isinstance(native["parameters"], dict) or len(json.dumps(native["parameters"], ensure_ascii=False)) > 32768 or
                any(type(value) not in (str, int, float, bool) for value in native["parameters"].values()) or not reads):
            raise ValueError("无效的原生技能绑定")
        result["native_skill"] = native
    workflow = raw.get("workflow")
    if workflow is not None:
        if (not isinstance(workflow, dict) or (set(workflow) - {"parameters", "steps"}) != {
                "skill", "scope", "digest", "credential_id", "credential_revision", "policy", "profile_digest"} or
                not isinstance(workflow["skill"], str) or not re.fullmatch(r"[a-z][a-z0-9-]{0,63}", workflow["skill"]) or
                workflow["scope"] not in ("global", "project") or
                any(not isinstance(workflow[key], str) or not re.fullmatch(r"[a-f0-9]{64}", workflow[key])
                    for key in ("digest", "profile_digest")) or
                not isinstance(workflow["credential_id"], str) or not re.fullmatch(r"[a-f0-9-]{36}", workflow["credential_id"]) or
                type(workflow["credential_revision"]) is not int or workflow["credential_revision"] < 1 or
                not isinstance(workflow["policy"], dict) or len(json.dumps(workflow["policy"])) > 5000 or not output or
                not isinstance(workflow.get("parameters", {}), dict) or len(json.dumps(workflow.get("parameters", {}), ensure_ascii=False)) > 32768 or
                any(type(value) not in (str, int, float, bool) for value in workflow.get("parameters", {}).values())):
            raise ValueError("无效的已授权工作流")
        steps = workflow.get("steps", [])
        if (not isinstance(steps, list) or len(steps) > 16 or len(json.dumps(steps, ensure_ascii=False)) > 16384 or
            any(not isinstance(step, dict) or not isinstance(step.get("id"), str) or
                not re.fullmatch(r"[a-z][a-z0-9_-]{0,39}", step["id"]) or step.get("kind") not in ("program", "mcp") for step in steps) or
            len({step["id"] for step in steps}) != len(steps)):
            raise ValueError("无效的工作流步骤")
        for index, step in enumerate(steps):
            rules = {"ifPreviousContains", "usePreviousOutput"} & step.keys()
            if rules and index == 0:
                raise ValueError("第一个步骤没有前序输出")
            match = step.get("ifPreviousContains")
            if "ifPreviousContains" in rules and (not isinstance(match, str) or not 1 <= len(match) <= 256):
                raise ValueError("前序输出的匹配条件无效")
            output = step.get("usePreviousOutput")
            if "usePreviousOutput" in rules and (
                (step["kind"] == "program" and output is not True) or
                (step["kind"] == "mcp" and (not isinstance(output, str) or not re.fullmatch(r"[a-zA-Z_][a-zA-Z0-9_]{0,63}", output)))
            ):
                raise ValueError("前序输出传递目标无效")
            if step["kind"] == "program":
                if (set(step) - rules != {"id", "kind", "task", "revision"} or not isinstance(step["task"], str) or
                        type(step["revision"]) is not int or step["revision"] < 1):
                    raise ValueError("工作流程序必须引用已授权任务")
            elif (set(step) - rules != {"id", "kind", "server", "tool", "arguments", "fingerprint"} or
                  any(not isinstance(step[key], str) or not 1 <= len(step[key]) <= 128 for key in ("server", "tool", "fingerprint")) or
                  not isinstance(step["arguments"], dict) or output in step["arguments"]):
                raise ValueError("无效的只读 MCP 步骤")
        result["workflow"] = workflow
    return result


class TaskSchedulerStore:
    def __init__(self, store, clock, catalog):
        self.store, self.db, self.clock, self.catalog = store, store.connection, clock, catalog

    @contextmanager
    def transaction(self):
        with self.db:
            self.db.execute("BEGIN IMMEDIATE")
            yield

    def _scope(self, task):
        if task["kind"] == "reminder":
            return None
        if task["kind"] == "program" and not task["project_id"]:
            return None
        row = self.db.execute("SELECT path FROM projects WHERE id=?", (task["project_id"],)).fetchone()
        if not row or self.store.get_setting("project.hidden:" + task["project_id"]) == "1" or not os.path.isdir(row["path"]):
            raise ValueError("已授权工程不可用")
        if task["kind"] == "program":
            return os.path.realpath(row["path"])
        if json.loads(task["options"]).get("workflow"):
            return os.path.realpath(row["path"])
        catalog = self.catalog()
        profile = next((p for p in catalog["profiles"] if p["model_profile_id"] == task["profile_id"]), None)
        connection = profile and next((c for c in catalog["connections"] if c["connection_id"] == profile["connection_id"] and c["enabled"]), None)
        if not connection or connection["provider_type"] != "ollama":
            raise ValueError("无人值守任务需要启用的本地 Ollama 模型配置")
        return [os.path.realpath(row["path"]), profile, connection]

    def local_profile(self, profile_id):
        catalog = self.catalog()
        profile = next((p for p in catalog["profiles"] if p["model_profile_id"] == profile_id), None)
        connection = profile and next((c for c in catalog["connections"] if c["connection_id"] == profile["connection_id"] and c["enabled"]), None)
        if not connection or connection["provider_type"] != "ollama":
            raise ValueError("请选择启用的已保存本地模型")
        return {"profile": profile, "base_url": connection["base_url"]}

    def _fingerprint(self, task, *, program_fingerprint=None):
        fields = [task[key] for key in ("kind", "project_id", "profile_id", "title", "body", "target_file", "expected", "rule", "zone", "missed", "retries", "timeout")]
        if task["options"] != "{}":
            fields.append(json.loads(task["options"]))
        if task["kind"] == "program":
            from agent.tools.scheduled_program import resolve_program
            resolved = resolve_program(json.loads(task["options"]), self._scope(task)).fingerprint
            if program_fingerprint is not None and program_fingerprint != resolved:
                raise ValueError("脚本或解释器在授权期间发生变化")
            fields.append(resolved)
        return hashlib.sha256(json.dumps([fields, self._scope(task)], sort_keys=True).encode()).hexdigest()

    def _task(self, task_id):
        task = self.db.execute("SELECT * FROM scheduled_tasks WHERE id=? AND deleted=0", (task_id,)).fetchone()
        if not task or json.loads(task["options"]).get("trial"):
            raise ValueError("任务不存在")
        return dict(task)

    def _authorized(self, task):
        if task["kind"] == "reminder":
            return True
        grant = self.db.execute("SELECT fingerprint FROM scheduled_grants WHERE task_id=? AND revision=? AND revoked_at IS NULL", (task["id"], task["revision"])).fetchone()
        try:
            return bool(grant and grant["fingerprint"] == self._fingerprint(task))
        except (ValueError, OSError):
            return False

    def _stop_task_runs(self, task_id, now):
        self.db.execute("""UPDATE scheduled_runs SET state='cancelled', code='CONFIG_CHANGED', finished_at=?
                        WHERE task_id=? AND state IN ('queued','running','retry_wait')""", (now, task_id))

    def save(self, data, authorize=False, *, program_fingerprint=None, trial=False):
        title, body, expected, target = (data.get(key, "") for key in ("title", "body", "expected", "target_file"))
        if not all(isinstance(value, str) for value in (title, body, expected, target)) or not title.strip() or len(title) > 120 or not body.strip() or len(body) > 6000:
            raise ValueError("标题或内容不符合长度要求")
        kind, zone = data.get("kind"), data.get("zone")
        if kind not in ("reminder", "smart", "program"):
            raise ValueError("无效任务类型")
        options = {}
        if kind == "program":
            from agent.tools.scheduled_program import validate_program
            options = validate_program(data.get("options"))
        if kind == "smart" and data.get("options"):
            options=smart_options(data["options"])
        if trial and (not authorize or not (kind == "program" and program_fingerprint or kind == "smart" and
                                            (options.get("workflow") or options.get("native_skill")))):
            raise ValueError("试运行需要确认程序或工作流授权")
        if kind != "reminder" and isinstance(data.get("options"),dict):
            for name in ("notify_success","notify_failure"):
                if name in data["options"]:
                    if type(data["options"][name]) is not bool:
                        raise ValueError("无效的任务通知选项")
                    options[name]=data["options"][name]
            overlap=data["options"].get("overlap","skip")
            if overlap not in ("skip","coalesce"):
                raise ValueError("无效的重叠执行策略")
            if overlap=="coalesce":
                options["overlap"]=overlap
        if kind == "smart" and not options.get("workflow") and not options.get("read_paths") and not re.fullmatch(r"[A-Za-z0-9_.:-]{6,80}", expected):
            raise ValueError("智能任务需要由用户指定的可验证结果标记（6–80 个 ASCII 字符）")
        if kind == "smart" and not options.get("workflow") and not options.get("read_paths") and not valid_relative(target):
            raise ValueError("请输入相对于工程根目录的单个文件路径")
        source=data.get("source_thread_id")
        if source is not None:
            if not isinstance(source,str) or len(source)>128:
                raise ValueError("来源会话无效")
            previous_source=self.db.execute("SELECT project_id FROM threads WHERE id=?", (source,)).fetchone()
            if previous_source:
                options["source_thread_id"]=source
                options["source_project_id"]=previous_source["project_id"]
        zone_info(zone)
        rule = validate_rule(data.get("rule"))
        missed, retries, timeout = (data.get(key) for key in ("missed", "retries", "timeout"))
        valid_timeout = type(timeout) is int and (
            (kind in ("program", "smart") and timeout == 0) or 5 <= timeout <= (86400 if kind == "program" else 900)
        )
        if missed not in ("skip", "coalesce") or type(retries) is not int or not 0 <= retries <= 3 or not valid_timeout:
            raise ValueError("无效错过、重试或超时设置")
        if type(data.get("enabled")) is not bool or (kind == "smart" and not all(isinstance(data.get(key), str) and data[key] for key in ("project_id", "profile_id"))):
            raise ValueError("缺少启用状态、工程或模型")
        if trial:
            options["trial"] = True
            data = {**data, "id": None, "enabled": False}
            title = f"【测试】{title.strip()}"[:120]
            retries = 0
        now = self.clock()
        with self.transaction():
            if trial and self.db.execute("""SELECT 1 FROM scheduled_runs r
                    JOIN scheduled_tasks t ON t.id=r.task_id
                    WHERE r.state IN ('queued','running','retry_wait') AND json_extract(t.options,'$.trial')=1""").fetchone():
                raise ValueError("已有测试任务正在运行或排队")
            previous = self._task(data["id"]) if data.get("id") else None
            if previous and data.get("revision") != previous["revision"]:
                raise ValueError("任务已更新，请刷新后再编辑")
            if previous:
                old_options=json.loads(previous["options"])
                for name in ("source_thread_id","source_project_id"):
                    if name in old_options:
                        options.setdefault(name,old_options[name])
            task = dict(
                id=previous["id"] if previous else uuid4().hex, title=title.strip(), kind=kind,
                project_id=(data.get("project_id") or None) if kind in ("smart", "program") else None,
                profile_id=data.get("profile_id") if kind == "smart" else None,
                body=body.strip(), expected=expected if kind == "smart" else "", target_file=target if kind == "smart" else "",
                rule=json.dumps(rule, sort_keys=True), zone=zone, enabled=int(data["enabled"]),
                next_run_at=next_after(rule, zone, now - 1) if data["enabled"] else None,
                missed=missed, retries=retries, timeout=timeout, revision=previous["revision"] + 1 if previous else 1,
                options=json.dumps(options, sort_keys=True),
            )
            fingerprint = self._fingerprint(task, program_fingerprint=program_fingerprint) if kind != "reminder" and authorize else None
            if kind != "reminder" and not authorize:
                task["enabled"], task["next_run_at"] = 0, None
            self.db.execute("""
                INSERT INTO scheduled_tasks(id,title,kind,project_id,profile_id,body,target_file,expected,rule,zone,enabled,next_run_at,missed,retries,timeout,revision,options)
                VALUES(:id,:title,:kind,:project_id,:profile_id,:body,:target_file,:expected,:rule,:zone,:enabled,:next_run_at,:missed,:retries,:timeout,:revision,:options)
                ON CONFLICT(id) DO UPDATE SET title=excluded.title,kind=excluded.kind,project_id=excluded.project_id,
                profile_id=excluded.profile_id,body=excluded.body,target_file=excluded.target_file,expected=excluded.expected,rule=excluded.rule,zone=excluded.zone,
                enabled=excluded.enabled,next_run_at=excluded.next_run_at,missed=excluded.missed,retries=excluded.retries,
                timeout=excluded.timeout,revision=excluded.revision,options=excluded.options
            """, task)
            if previous:
                self.db.execute("UPDATE scheduled_grants SET revoked_at=? WHERE task_id=? AND revoked_at IS NULL", (now, task["id"]))
                self._stop_task_runs(task["id"], now)
            if fingerprint and authorize:
                self.db.execute("INSERT INTO scheduled_grants VALUES(?,?,?,?,NULL)", (task["id"], task["revision"], fingerprint, now))
            if trial:
                return {"run_id": self._queue(task, now)}
        return self._public(task)

    def _public(self, task):
        options=json.loads(task["options"])
        return {**task, "rule": json.loads(task["rule"]), "options":options, "authorized": self._authorized(task),
                "source_thread_id":options.get("source_thread_id"), "source_project_id":options.get("source_project_id")}

    def toggle(self, task_id, enabled):
        if type(enabled) is not bool:
            raise ValueError("无效任务状态")
        now = self.clock()
        with self.transaction():
            task = self._task(task_id)
            if enabled and not self._authorized(task):
                raise ValueError("任务需要重新授权")
            due = next_after(json.loads(task["rule"]), task["zone"], now - 1) if enabled else None
            self.db.execute("UPDATE scheduled_tasks SET enabled=?,next_run_at=? WHERE id=?", (enabled, due, task_id))
            if not enabled:
                self._stop_task_runs(task_id, now)

    def revoke(self, task_id, *, delete=False):
        now = self.clock()
        with self.transaction():
            self._task(task_id)
            self.db.execute("UPDATE scheduled_grants SET revoked_at=? WHERE task_id=? AND revoked_at IS NULL", (now, task_id))
            self.db.execute("UPDATE scheduled_tasks SET enabled=0,next_run_at=NULL,deleted=? WHERE id=?", (delete, task_id))
            self._stop_task_runs(task_id, now)

    def _queue(self, task, now, scheduled_at=None, state="queued", code=None):
        run_id = uuid4().hex
        finished = now if state in TERMINAL_STATES else None
        self.db.execute("""INSERT OR IGNORE INTO scheduled_runs
            (id,task_id,scheduled_at,queued_at,finished_at,state,revision,code) VALUES(?,?,?,?,?,?,?,?)""",
            (run_id, task["id"], scheduled_at, now, finished, state, task["revision"], code))
        return run_id

    def run_now(self, task_id):
        with self.transaction():
            task = self._task(task_id)
            if not self._authorized(task):
                raise ValueError("任务没有有效授权")
            if self.db.execute("SELECT 1 FROM scheduled_runs WHERE task_id=? AND state IN ('queued','running','retry_wait')", (task_id,)).fetchone():
                return self._queue(task, self.clock(), state="skipped", code="TASK_ALREADY_ACTIVE")
            return self._queue(task, self.clock())

    def claim(self, *, smart_available, paused=False, busy_projects=(), finishing_tasks=()):
        now = self.clock()
        with self.transaction():
            if paused:
                return None
            due = self.db.execute("SELECT * FROM scheduled_tasks WHERE enabled=1 AND deleted=0 AND next_run_at<=?", (now,)).fetchall()
            for task in due:
                stamp = task["next_run_at"]
                future = next_after(json.loads(task["rule"]), task["zone"], now)
                self.db.execute("UPDATE scheduled_tasks SET next_run_at=? WHERE id=?", (future, task["id"]))
                if not self._authorized(task):
                    self._queue(task, now, stamp, "waiting_approval", "AUTHORIZATION_REQUIRED")
                    self.db.execute("UPDATE scheduled_tasks SET enabled=0,next_run_at=NULL WHERE id=?", (task["id"],))
                elif now - stamp >= GRACE_MS and task["missed"] == "skip":
                    self._queue(task, now, stamp, "skipped", "MISSED")
                else:
                    occupied={row[0] for row in self.db.execute(
                        "SELECT state FROM scheduled_runs WHERE task_id=? AND state IN ('queued','running','retry_wait')", (task["id"],))}
                    if not occupied or (occupied=={"running"} and json.loads(task["options"]).get("overlap")=="coalesce"):
                        self._queue(task, now, stamp)
                    else:
                        self._queue(task, now, stamp, "skipped", "TASK_ALREADY_ACTIVE")
            self.db.execute("""UPDATE scheduled_runs SET state='failed',code='RETRY_EXPIRED',finished_at=?,retry_at=NULL
                WHERE state='retry_wait' AND queued_at+3600000<=?""", (now, now))
            rows = self.db.execute("""SELECT r.id AS run_id,r.attempt,r.revision AS run_revision,t.*
                FROM scheduled_runs r JOIN scheduled_tasks t ON t.id=r.task_id
                WHERE (r.state='queued' OR (r.state='retry_wait' AND r.retry_at<=?)) AND t.deleted=0
                AND (t.kind!='smart' OR ? OR json_extract(t.options,'$.workflow') IS NOT NULL) ORDER BY r.queued_at,r.id""",
                (now, smart_available)).fetchall()
            running = self.db.execute("""SELECT t.id,t.kind,t.options,t.project_id FROM scheduled_runs r
                JOIN scheduled_tasks t ON t.id=r.task_id WHERE r.state='running'""").fetchall()
            occupied_projects = set(busy_projects) | {r["project_id"] for r in running if r["project_id"]}
            for row in rows:
                workflow = bool(json.loads(row["options"]).get("workflow"))
                if (row["id"] in finishing_tasks or any(r["id"] == row["id"] for r in running) or
                        row["project_id"] in occupied_projects or
                        sum(r["kind"] == row["kind"] and bool(json.loads(r["options"]).get("workflow")) == workflow
                            for r in running) >= (3 if row["kind"] == "program" else 1)):
                    continue
                if row["revision"] != row["run_revision"] or not self._authorized(row):
                    self.db.execute("UPDATE scheduled_runs SET state='waiting_approval',code='AUTHORIZATION_REQUIRED',finished_at=? WHERE id=?", (now, row["run_id"]))
                    continue
                self.db.execute("UPDATE scheduled_runs SET state='running',started_at=?,attempt=attempt+1 WHERE id=?", (now, row["run_id"]))
                return {**dict(row), "options":json.loads(row["options"]), "attempt": row["attempt"] + 1, "scope": self._scope(row)}
        return None

    def active(self, run_id, *, validate_scope=True):
        row = self.db.execute("""SELECT t.*,r.revision AS run_revision FROM scheduled_runs r
            JOIN scheduled_tasks t ON t.id=r.task_id WHERE r.id=? AND r.state='running' AND t.deleted=0""", (run_id,)).fetchone()
        if not row or row["revision"] != row["run_revision"]:
            return False
        if validate_scope or row["kind"] != "program":
            return self._authorized(row)
        return self.db.execute("""SELECT 1 FROM scheduled_grants
            WHERE task_id=? AND revision=? AND revoked_at IS NULL""",(row["id"],row["revision"])).fetchone() is not None

    def cancel(self, run_id):
        with self.transaction():
            self.db.execute("""UPDATE scheduled_runs SET state='cancelled',code='USER_CANCELLED',finished_at=?
                WHERE id=? AND state IN ('queued','running','retry_wait')""", (self.clock(), run_id))

    def program_progress(self, run_id, details):
        with self.transaction():
            self.db.execute("UPDATE scheduled_runs SET details=? WHERE id=? AND state='running'",
                            (json.dumps(details, ensure_ascii=False), run_id))

    def workflow_checkpoint(self, run_id, value=None):
        with self.transaction():
            run = self.db.execute("""SELECT t.id,t.options,t.revision
                FROM scheduled_runs r JOIN scheduled_tasks t ON t.id=r.task_id
                WHERE r.id=? AND r.state='running' AND t.revision=r.revision AND t.deleted=0""", (run_id,)).fetchone()
            if not run or not json.loads(run["options"]).get("workflow"):
                raise ValueError("工作流运行已失效")
            identity = (run["id"], run["revision"])
            record = self.db.execute("SELECT value FROM scheduled_workflow_checkpoints WHERE task_id=? AND revision=?", identity).fetchone()
            previous = json.loads(record[0]) if record else None
            if value is not None:
                if (not isinstance(value, dict) or set(value) != {"version","sha256","phase"}
                    or not isinstance(value["version"], str) or not 1 <= len(value["version"]) <= 120
                    or not isinstance(value["sha256"], str) or not re.fullmatch(r"[a-f0-9]{64}", value["sha256"])
                    or value["phase"] not in ("downloading","downloaded","reported")):
                    raise ValueError("无效的工作流检查点")
                if value == previous:
                    return value
                if previous is None or previous["sha256"] != value["sha256"]:
                    allowed = (previous is None or previous["phase"] == "reported") and value["phase"] in ("downloading", "downloaded")
                else:
                    allowed = previous["version"] == value["version"] and (previous["phase"], value["phase"]) in (
                        ("downloading", "downloaded"), ("downloaded", "reported"),
                    )
                if not allowed:
                    raise ValueError("工作流检查点顺序无效")
                self.db.execute("""INSERT INTO scheduled_workflow_checkpoints VALUES(?,?,?)
                    ON CONFLICT(task_id,revision) DO UPDATE SET value=excluded.value""",
                    (*identity, json.dumps(value, ensure_ascii=False)))
                return value
            return previous

    def reserve_workflow_model(self, run_id, profile_id, input_bytes, max_output, *, online, unmetered=False, project_id=None):
        if type(input_bytes) is not int or not 1 <= input_bytes <= 2_000_000 or type(max_output) is not int or not 1 <= max_output <= 32768:
            raise ValueError("无效工作流模型预算参数")
        with self.transaction():
            row = self.db.execute("""SELECT t.*,c.value FROM scheduled_runs r
                JOIN scheduled_tasks t ON r.task_id=t.id
                JOIN scheduled_workflow_checkpoints c ON c.task_id=t.id AND c.revision=t.revision
                WHERE r.id=? AND r.state='running' AND r.revision=t.revision AND t.deleted=0""", (run_id,)).fetchone()
            if not row or json.loads(row["value"]).get("phase") != "downloaded":
                raise ValueError("工作流没有可分析的已核验文件")
            policy = json.loads(row["options"])["workflow"]["policy"]
            if profile_id not in policy.get("profiles", []) or (online and not policy.get("allowOnline") is True) or (online and not policy.get("allowCharges") is True):
                raise ValueError("模型未获当前工作流授权")
            if online and unmetered:
                if row["project_id"] != project_id or not self._authorized(row):
                    raise ValueError("工作流授权已撤销")
                return
            cap_calls, cap_tokens = policy.get("requests"), policy.get("tokens")
            if type(cap_calls) is not int or not 1 <= cap_calls <= 32 or type(cap_tokens) is not int or not 128 <= cap_tokens <= 2_000_000:
                raise ValueError("工作流预算配置无效")
            identity = (row["id"], row["revision"], json.loads(row["value"])["sha256"])
            previous = self.db.execute("SELECT calls,tokens FROM scheduled_workflow_budget WHERE task_id=? AND revision=? AND sha256=?", identity).fetchone()
            calls, tokens = previous if previous else (0, 0)
            needed = input_bytes + max_output
            if calls >= cap_calls or tokens + needed > cap_tokens:
                raise ValueError("工作流文件的请求或 Token 预算已用尽")
            self.db.execute("""INSERT INTO scheduled_workflow_budget VALUES(?,?,?,?,?)
                ON CONFLICT(task_id,revision,sha256) DO UPDATE SET calls=excluded.calls,tokens=excluded.tokens""",
                (*identity, calls+1, tokens+needed))

    def workflow_step(self, run_id, step_id, operation="get", evidence=None):
        """Journal a step against the authorized revision and verified input digest."""
        with self.transaction():
            row = self.db.execute("""SELECT t.*,r.revision AS run_revision,c.value FROM scheduled_runs r
                JOIN scheduled_tasks t ON r.task_id=t.id
                JOIN scheduled_workflow_checkpoints c ON c.task_id=t.id AND c.revision=t.revision
                WHERE r.id=? AND r.state='running' AND t.deleted=0""", (run_id,)).fetchone()
            if not row or row["revision"] != row["run_revision"] or not self._authorized(row):
                raise ValueError("工作流步骤授权已撤销")
            checkpoint = json.loads(row["value"])
            workflow = json.loads(row["options"]).get("workflow", {})
            steps = workflow.get("steps", [])
            index = next((i for i, item in enumerate(steps) if item["id"] == step_id), None)
            step = steps[index] if index is not None else None
            if not step or checkpoint["phase"] != "downloaded":
                raise ValueError("当前步骤或下载证据未获授权")
            identity = (row["id"], row["revision"], checkpoint["sha256"], step_id)
            existing = self.db.execute("""SELECT owner,state,evidence FROM scheduled_workflow_steps
                WHERE task_id=? AND revision=? AND sha256=? AND step_id=?""", identity).fetchone()
            previous = None
            if index:
                previous = self.db.execute("""SELECT evidence FROM scheduled_workflow_steps
                    WHERE task_id=? AND revision=? AND sha256=? AND step_id=? AND state='completed'""",
                    (*identity[:3], steps[index-1]["id"])).fetchone()
                if not previous:
                    raise ValueError("前序工作流步骤尚未完成")
            if operation == "begin":
                if existing:
                    raise ValueError("步骤已经执行或状态不确定，需要人工检查")
                self.db.execute("INSERT INTO scheduled_workflow_steps VALUES(?,?,?,?,?,'running',NULL)", (*identity, run_id))
                return {}
            if operation == "finish":
                if not existing or existing["state"] != "running" or existing["owner"] != run_id or not isinstance(evidence,str) or len(evidence) > 24576:
                    raise ValueError("无效工作流步骤完成证据")
                self.db.execute("""UPDATE scheduled_workflow_steps SET state='completed',evidence=?
                    WHERE task_id=? AND revision=? AND sha256=? AND step_id=?""", (evidence,*identity))
                return {}
            return {"step":step,"record":dict(existing) if existing else None,"root": self._scope(row),
                    "artifact":checkpoint["sha256"],"timeout":row["timeout"],
                    "project_id":row["project_id"],"previous":previous["evidence"] if previous else None}

    def workflow_program(self, project_id, task_id, revision=None):
        task = self._task(task_id)
        if (task["kind"] != "program" or task["project_id"] != project_id or not task["enabled"] or
                (revision is not None and task["revision"] != revision) or not self._authorized(task)):
            raise ValueError("本地程序授权无效或已变更")
        return dict(task, options=json.loads(task["options"]), scope=self._scope(task))

    def finish(self, run_id, state, code=None, result=None, *, retryable=False, model=None, details=None):
        if state not in TERMINAL_STATES:
            raise ValueError("无效执行终态")
        now = self.clock()
        with self.transaction():
            row = self.db.execute("""SELECT r.attempt,r.queued_at,t.retries,t.timeout,t.options FROM scheduled_runs r
                JOIN scheduled_tasks t ON t.id=r.task_id WHERE r.id=? AND r.state='running'""", (run_id,)).fetchone()
            if not row:
                return False
            retry = now + 1000 * json.loads(row["options"]).get("retry_seconds",15) * (2 ** (row["attempt"] - 1))
            saved = json.dumps(details, ensure_ascii=False) if details else None
            if retryable and state == "failed" and row["attempt"] <= row["retries"] and retry + row["timeout"] * 1000 <= row["queued_at"] + 3_600_000:
                self.db.execute("UPDATE scheduled_runs SET state='retry_wait',retry_at=?,code=?,details=? WHERE id=?", (retry, code, saved, run_id))
            else:
                self.db.execute("UPDATE scheduled_runs SET state=?,code=?,result=?,finished_at=?,retry_at=NULL,model=?,details=? WHERE id=?",
                                (state, code, result, now, model, saved, run_id))
            if saved:
                self.db.execute("""UPDATE scheduled_runs SET details=NULL WHERE id IN (
                    SELECT id FROM scheduled_runs WHERE details IS NOT NULL ORDER BY queued_at DESC,id LIMIT -1 OFFSET 200
                )""")
            return True

    def recover(self):
        with self.transaction():
            self.db.execute("""UPDATE scheduled_runs SET state='interrupted',code='SERVICE_INTERRUPTED',finished_at=? WHERE state='running'""", (self.clock(),))
            self.db.execute("""UPDATE scheduled_runs SET state='interrupted',code='SERVICE_INTERRUPTED',finished_at=?
                WHERE state='queued' AND task_id IN (SELECT id FROM scheduled_tasks WHERE json_extract(options,'$.trial')=1)""",
                (self.clock(),))

    def list(self):
        tasks = [self._public(dict(row)) for row in self.db.execute(
            "SELECT * FROM scheduled_tasks WHERE deleted=0 AND COALESCE(json_extract(options,'$.trial'),0)=0 ORDER BY title,id")]
        runs = [{**dict(row),"details":json.loads(row["details"]) if row["details"] else None} for row in self.db.execute("""SELECT r.*,t.title FROM scheduled_runs r JOIN scheduled_tasks t ON r.task_id=t.id
            ORDER BY r.queued_at DESC,r.id LIMIT 200""")]
        return {"tasks": tasks, "runs": runs, "history_days": int(self.store.get_setting("scheduler.history_days") or "0")}

    def retain(self, days):
        if type(days) is not int or days not in (0, 7, 30, 90):
            raise ValueError("无效保留周期")
        self.store.set_setting("scheduler.history_days", str(days))
        self.trim_results(days)

    def trim_results(self, days):
        if days:
            with self.transaction():
                self.db.execute("""UPDATE scheduled_runs SET result=NULL,model=NULL,details=NULL
                    WHERE state IN ('succeeded','skipped','cancelled') AND finished_at<? AND (result IS NOT NULL OR model IS NOT NULL OR details IS NOT NULL)""",
                    (self.clock()-days*86_400_000,))
