"""Compile and execute user-approved scheduled programs using the owned process runtime."""
from __future__ import annotations

import asyncio
from dataclasses import dataclass
import hashlib
import os
from pathlib import Path
import re
import shutil
from tempfile import TemporaryDirectory
from typing import Callable

from agent.core.diagnostics import redact_text
from agent.tools.base import ToolError
from agent.tools.processes import ProcessManager
from agent.tools.workspace import Workspace

EXTENSIONS = {
    "python": {".py"}, "venv": {".py"}, "uv": {".py"}, "powershell": {".ps1"},
    "cmd": {".bat", ".cmd"}, "exe": {".exe"} if os.name == "nt" else {""},
    "node": {".js", ".mjs", ".cjs"}, "bash": {".sh"},
}
ENV_ALLOW = {"PATH", "PATHEXT", "SYSTEMROOT", "SYSTEMDRIVE", "WINDIR", "COMSPEC",
             "USERPROFILE", "HOME", "APPDATA", "LOCALAPPDATA", "TMPDIR", "TEMP", "TMP", "LANG", "LC_ALL"}
PROXY_KEYS = {"HTTP_PROXY","HTTPS_PROXY","ALL_PROXY","NO_PROXY"}
LOG_LIMIT = 16384
INTERPRETERS = {
    "python": ("python", "python3"), "uv": ("uv",),
    "powershell": ("powershell.exe", "pwsh.exe") if os.name == "nt" else ("pwsh",),
    "cmd": ("cmd.exe",), "node": ("node",), "bash": ("bash",),
}


def _venv_python(root: Path) -> Path:
    return root / (".venv/Scripts/python.exe" if os.name == "nt" else ".venv/bin/python")


def suggest_program(file: str, project: str | None):
    root = Path(project).resolve(strict=True) if project else None
    script = Path(file)
    if root:
        script = root / script
    if not script.is_absolute():
        raise ValueError("请选择绝对脚本路径")
    script = script.resolve(strict=True)
    if not script.is_file() or (root and not script.is_relative_to(root)):
        raise ValueError("脚本必须位于已选工程内")
    runtimes = ("python", "powershell", "cmd", "exe", "node", "bash")
    runtime = next((name for name in runtimes if script.suffix.lower() in EXTENSIONS[name]), None)
    if not runtime:
        raise ValueError("不支持此脚本格式")
    cwd = script.parent
    if runtime == "python":
        for folder in (cwd, *cwd.parents):
            if root and not folder.is_relative_to(root):
                break
            has_project = (folder / "pyproject.toml").is_file()
            if has_project and (folder / "uv.lock").is_file() and shutil.which("uv"):
                cwd, runtime = folder, "uv"
                break
            if _venv_python(folder).is_file():
                cwd, runtime = folder, "venv"
                break
            if has_project or (folder / ".git").exists():
                break
    missing = runtime in INTERPRETERS and not any(shutil.which(name) for name in INTERPRETERS[runtime])
    return {
        "title": script.stem, "body": f"运行脚本 {script.name}", "kind": "program",
        "options": {
            "runtime": runtime, "program": str(script.relative_to(cwd)),
            "cwd": str(cwd.relative_to(root)) if root else str(cwd),
        },
        "warning": f"未找到 {runtime}，请选择已安装的运行环境" if missing else "",
    }


def validate_program(data):
    if not isinstance(data, dict) or data.get("runtime") not in EXTENSIONS:
        raise ValueError("请选择程序运行环境")
    options = {name:data.get(name, "") for name in ("program","cwd","executable","output_file","output_marker")}
    if any(not isinstance(value, str) or len(value)>1024 or any(ord(c)<32 for c in value) for value in options.values()):
        raise ValueError("无效程序路径、工作目录或验收参数")
    if not options["program"] or not options["cwd"]:
        raise ValueError("请选择程序和工作目录")
    args, env = data.get("args", []), data.get("env", {})
    if (not isinstance(args,list) or len(args)>64 or
        any(not isinstance(arg,str) or len(arg)>1024 or any(ord(c)<32 for c in arg) for arg in args) or
        sum(len(arg) for arg in args)>6000):
        raise ValueError("参数必须是有界字符串列表")
    if (not isinstance(env,dict) or len(env)>40 or any(
        not isinstance(key,str) or not re.fullmatch(r"[A-Za-z_][A-Za-z_0-9]{0,63}",key)
        or not isinstance(value,str) or len(value)>2048 or any(ord(c)<32 for c in value)
        or key.upper() in PROXY_KEYS or re.search(r"SECRET|PASSWORD|TOKEN|API_?KEY|CREDENTIAL",key,re.I)
        for key,value in (env.items() if isinstance(env,dict) else ()))):
        raise ValueError("环境变量只能保存非敏感配置")
    policy = data.get("script_policy","fixed")
    retry = data.get("retry_seconds",15)
    inherit = data.get("inherit_proxy",False)
    if policy not in ("fixed","path") or type(retry) is not int or not 5<=retry<=600 or type(inherit) is not bool:
        raise ValueError("无效的脚本授权、代理继承或重试规则")
    return {**options,"runtime":data["runtime"],"args":args,"env":env,"script_policy":policy,
            "retry_seconds":retry,"inherit_proxy":inherit}


def _validated_path(value: str, base: Path) -> Path:
    raw = base / value
    result = raw.resolve(strict=True)
    if not Path(value).is_absolute() and not result.is_relative_to(base):
        raise ValueError("相对路径超出工作目录")
    return result


def _digest(file: Path) -> str:
    if file.stat().st_size>512*1024*1024:
        raise ValueError("程序文件过大，无法固定版本")
    with file.open("rb") as stream:
        return hashlib.file_digest(stream,"sha256").hexdigest()


@dataclass(frozen=True)
class ResolvedProgram:
    cwd: Path
    argv: list[str]
    cmd: str | None
    target: Path
    fingerprint: list[str]


def resolve_program(options, project: str | None = None) -> ResolvedProgram:
    try:
        return _resolve_program(options, project)
    except OSError as exc:
        raise ValueError("工作目录、脚本或解释器不存在或不可访问") from exc


def _resolve_program(options, project):
    cfg = validate_program(options)
    runtime = cfg["runtime"]
    if not project and not Path(cfg["cwd"]).is_absolute():
        raise ValueError("未关联工程时需要绝对工作目录")
    cwd = _validated_path(cfg["cwd"], Path(project) if project else Path(cfg["cwd"]).parent)
    if not cwd.is_dir() or (project and not cwd.is_relative_to(Path(project))):
        raise ValueError("工作目录必须在已关联工程内")
    target = _validated_path(cfg["program"],cwd)
    if not target.is_file() or target.suffix.lower() not in EXTENSIONS[runtime]:
        raise ValueError("脚本类型与所选运行环境不匹配")
    if project and not target.is_relative_to(Path(project)):
        raise ValueError("脚本必须在已关联工程内")
    if runtime=="exe":
        binary=target
    elif cfg["executable"]:
        binary=_validated_path(cfg["executable"],cwd)
    elif runtime=="venv":
        binary=_venv_python(cwd)
    else:
        exact=next((found for name in INTERPRETERS[runtime] if (found:=shutil.which(name))),None)
        if not exact:
            raise ValueError(f"未安装相应运行环境（{runtime}）")
        binary=Path(exact).resolve(strict=True)
    if not binary.is_file() or (os.name=="nt" and binary.suffix.lower()!=".exe"):
        raise ValueError("解释器必须是可执行程序")
    args = cfg["args"]
    cmd=None
    if runtime=="cmd":
        if os.name!="nt" or cfg["executable"]:
            raise ValueError("批处理需要 Windows 自带 CMD")
        if any(re.search(r'[%!"^&|<>\r\n]',arg) for arg in [str(target),*args]):
            raise ValueError("BAT/CMD 路径和参数不支持命令元字符")
        cmd="call " + " ".join(f'"{part}"' for part in [str(target),*args])
        argv=[]
    elif runtime=="uv":
        argv=[str(binary),"run","--locked","--no-sync","python",str(target),*args]
    elif runtime=="powershell":
        argv=[str(binary),"-NoLogo","-NoProfile","-NonInteractive","-File",str(target),*args]
    elif runtime=="exe":
        argv=[str(target),*args]
    else:
        argv=[str(binary),str(target),*args]
    fingerprint=[str(cwd),str(binary),str(target),str(binary.resolve(strict=True))]
    if cfg["script_policy"]=="fixed":
        fingerprint.append(_digest(target))
    return ResolvedProgram(cwd,argv,cmd,target,fingerprint)


async def run_program(run, active: Callable[[], bool], proxy_environment=None, *, remain_active=None, on_progress=None,
                      workflow_environment=None):
    cfg=run["options"]
    try:
        command=resolve_program(cfg,run["scope"])
    except ValueError:
        return {"state":"waiting_approval","code":"PROGRAM_UNAVAILABLE"}
    if not active():
        return {"state":"waiting_approval","code":"AUTHORIZATION_REQUIRED"}
    env={key:value for key,value in os.environ.items() if key.upper() in ENV_ALLOW}
    env.update(PYTHONUTF8="1",PYTHONUNBUFFERED="1")
    env.update(cfg["env"])
    if cfg["inherit_proxy"]:
        env.update(proxy_environment or {})
    env.update(workflow_environment or {})
    if os.name == "nt" and cfg["runtime"] == "powershell":
        executable = Path(command.argv[0])
        modules = executable.with_name("Modules")
        # Seed native module discovery without copying PowerShell 7 module paths.
        if (executable.name.lower() == "powershell.exe" and modules.is_dir()
                and not any(key.upper() == "PSMODULEPATH" for key in env)):
            env["PSModulePath"] = str(modules)
    owner=run["run_id"]
    def snapshot(session):
        result = session.result()
        details = {"pid": result.data["pid"], "duration_ms": result.duration_ms, "exit_code": result.exit_code,
                   "runtime": cfg["runtime"], "cwd": str(command.cwd),
                   "truncated": result.data["output_truncated"] or len(result.stdout)>LOG_LIMIT or len(result.stderr)>LOG_LIMIT}
        for stream in ("stdout", "stderr"):
            details[stream] = redact_text(getattr(result, stream)[-LOG_LIMIT:],
                                          exact_secrets=tuple(cfg["env"].values()), max_chars=LOG_LIMIT)
        return result, details

    with TemporaryDirectory(prefix="lca-scheduled-program-") as logs:
        manager=ProcessManager(Workspace(command.cwd),logs,persist_output=False)
        try:
            session=await manager.launch(
                {"command":command.cmd or "scheduled "+cfg["runtime"],"shell":"cmd","timeout_seconds":run["timeout"] or None},
                owner=owner,argv=command.argv,owned_environment=env,allow_unbounded=True,
            )
            cursor = -1
            while not session.task.done():
                if not (remain_active or active)():
                    await manager.stop(session.id,owner=owner)
                    break
                if on_progress and session.cursor != cursor:
                    cursor = session.cursor
                    on_progress(snapshot(session)[1])
                await asyncio.wait({session.task},timeout=0.5)
            result, details = snapshot(session)
            if session.state!="exited":
                return {"state":"failed","code":result.data.get("error_code") or "PROGRAM_STOPPED","details":details}
            success_file=cfg.get("output_file")
            if success_file:
                try:
                    file=_validated_path(success_file,command.cwd)
                    if not file.is_relative_to(command.cwd) or not file.is_file():
                        raise ValueError("RESULT_FILE_UNVERIFIED")
                    details["output_file"] = str(file)
                except (ValueError,OSError):
                    return {"state":"partial","code":"RESULT_FILE_UNVERIFIED","details":details}
            if cfg.get("output_marker") and cfg["output_marker"] not in result.stdout:
                return {"state":"partial","code":"OUTPUT_MARKER_MISSING","details":details}
            return {"state":"succeeded","result":"程序退出码为 0，已核对所配置的结果条件","details":details}
        except ToolError as exc:
            return {"state":"failed","code":exc.code,"retryable":exc.code=="PROCESS_START_FAILED"}
        finally:
            await manager.close()
