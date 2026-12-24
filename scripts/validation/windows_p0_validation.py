"""One-command Windows candidate validation; stdlib bootstrap, no user data/model.
Only the generated share bundle is intended for upload. The isolated working
tree and transient tool artifacts are retained separately for local diagnosis.
"""
from __future__ import annotations

import argparse
import datetime as dt
import hashlib
import json
import os
from pathlib import Path
import platform
import re
import shutil
import subprocess
import stat
import sys
import tempfile
import time
import uuid
import zipfile

BRANCH = "fix/p0-run-lifecycle"
ROOT = Path(__file__).resolve().parents[2]
STEPS = {
    "preflight": "Windows, Git branch/commit and tools",
    "export": "Clean committed-source export",
    "python_deps": "Locked Python dependencies",
    "node_deps": "Locked desktop dependencies",
    "opencode": "Pinned native executable and license",
    "s0_parser": "S0 synthetic event contract checks",
    "s0_native": "S0 real native permission contract",
    "s1_python": "S1 Python permission decisions",
    "s2_job": "S2 native Windows Job three generations",
    "s2_python": "S2 process, lock, task and scheduler tests",
    "typescript": "TypeScript typecheck",
    "ts_tests": "TypeScript P0 and integration-unit tests",
    "electron_build": "Build desktop candidate",
    "electron_mock": "Real Electron / OpenCode loopback mock",
}
TS_TESTS = [
    "ownedEngineLifecycle", "openCodeSupervisor", "openCodeRuntime", "openCodeUpdateManager",
    "engineLease", "engineLease.cross", "engineInfrastructure", "engineEventBridge",
    "openCodePermissions", "scheduledSmart", "schedulerRunner", "localModelGateway",
    "openCodeRecovery", "interactiveTurnQueue", "openCodeConfig",
]
PY_S1 = ["test_shell_gate", "test_permissions", "test_m2_permissions", "test_v10_permissions"]
PY_S2 = ["test_opencode_data_service", "test_m2_processes", "test_engine_lease",
         "test_scheduler", "test_scheduled_program", "test_windows_p0_validation", "test_windows_process_identity", "test_node_offline_bundle"]
EXPECTED_SKIP = {"test_m2_processes.ProcessTests.test_sigterm_ignoring_descendant_is_killed_after_root_exit"}
MAX_LOG = 2_000_000


def stamp():
    return dt.datetime.now(dt.timezone.utc).isoformat()


def redact(text, replacements=()):
    # Child processes only receive our fresh profile and no API credentials.
    # Redact paths and credential-like diagnostic text as a second defense.
    value = str(text)
    for source, target in sorted(replacements, key=lambda row: -len(row[0])):
        if source:
            for variant in {source, source.replace("\\","/"), source.replace("/","\\")}:
                value = re.sub(re.escape(variant), lambda _:target, value, flags=re.I)
    value = re.sub(r"(?i)(https?://)[^\s/@]+:[^\s/@]+@", r"\1<redacted>@", value)
    value = re.sub(r"(?i)\b(?:Bearer|Basic)\s+[A-Za-z0-9+/=_\-.]+", "<redacted-auth>", value)
    value = re.sub(r'(?i)(["\']?(?:api[_-]?key|access[_-]?token|refresh[_-]?token|password|secret|authorization|cookie)["\']?\s*[:=]\s*)("[^"\r\n]*"|\'[^\'\r\n]*\'|[^\s,;]+)', r"\1<redacted>", value)
    value = re.sub(r"(?i)\b(?:sk-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9_]{12,}|github_pat_[A-Za-z0-9_]{12,})\b", "<redacted-token>", value)
    return value


def clean_environment(sandbox, inherited=None):
    source = os.environ if inherited is None else inherited
    allowed = {"SYSTEMROOT","WINDIR","SYSTEMDRIVE","COMSPEC","PATH","PATHEXT","PROGRAMFILES",
               "PROGRAMFILES(X86)","PROGRAMW6432","OS","PROCESSOR_ARCHITECTURE",
               "PROCESSOR_ARCHITEW6432","NUMBER_OF_PROCESSORS","ALLUSERSPROFILE","PROGRAMDATA"}
    env={k.upper():v for k,v in source.items() if k.upper() in allowed}
    home=sandbox/"home"
    temp=sandbox/"temp"
    for directory in (home,temp,home/"AppData"/"Roaming",home/"AppData"/"Local",sandbox/"cache",sandbox/"agent",sandbox/"desktop"):
        directory.mkdir(parents=True,exist_ok=True)
    env.update({
        "HOME":str(home), "USERPROFILE":str(home), "APPDATA":str(home/"AppData"/"Roaming"),
        "LOCALAPPDATA":str(home/"AppData"/"Local"), "TEMP":str(temp), "TMP":str(temp),
        "XDG_CONFIG_HOME":str(home/"config"), "XDG_DATA_HOME":str(home/"data"),
        "XDG_CACHE_HOME":str(sandbox/"cache"), "XDG_STATE_HOME":str(home/"state"),
        "UV_CACHE_DIR":str(sandbox/"cache"/"uv"), "UV_NO_CONFIG":"1",
        "NPM_CONFIG_CACHE":str(sandbox/"cache"/"npm"),"NPM_CONFIG_USERCONFIG":str(home/".npmrc"),
        "NPM_CONFIG_GLOBALCONFIG":str(home/"global.npmrc"),"NPM_CONFIG_REGISTRY":"https://registry.npmjs.org/",
        "PIP_CONFIG_FILE":os.devnull, "GIT_CONFIG_NOSYSTEM":"1", "GIT_CONFIG_GLOBAL":str(home/"empty-gitconfig"),
        "GIT_TERMINAL_PROMPT":"0", "GIT_CONFIG_COUNT":"1","GIT_CONFIG_KEY_0":"core.hooksPath","GIT_CONFIG_VALUE_0":str(home/"empty-hooks"),
        "PYTHONUTF8":"1","PYTHONUNBUFFERED":"1","PYTHONDONTWRITEBYTECODE":"1",
        "LCA_DATA_DIR":str(sandbox/"agent"),"LCA_DESKTOP_DATA_DIR":str(sandbox/"desktop"),"LCA_OPENAI_API_KEY":"",
        "CI":"1","NO_COLOR":"1","FORCE_COLOR":"0",
    })
    (home/"empty-hooks").mkdir(exist_ok=True)
    for name in ("empty-gitconfig",".npmrc","global.npmrc"):
        (home/name).touch(exist_ok=True)
    return env


def copy_cache(source, destination):
    """Copy npm content-addressed cache only, no user configs or junctions."""
    source=Path(source)/"_cacache"
    if not source.is_dir():
        raise RuntimeError("npm content-addressed cache missing")
    def safe(item):
        info=item.lstat()
        if item.is_symlink() or getattr(info,"st_file_attributes",0)&getattr(stat,"FILE_ATTRIBUTE_REPARSE_POINT",0x400):
            raise RuntimeError("Cache reparse point not supported")
    safe(source)
    for root, directories, files in os.walk(source,followlinks=False):
        relative=Path(root).relative_to(source)
        target=Path(destination)/"_cacache"/relative
        target.mkdir(parents=True,exist_ok=True)
        for name in directories+files:
            safe(Path(root)/name)
        for name in files:
            shutil.copy2(Path(root)/name,target/name)


def stage_electron_zip(package_folder, archive, expected_version):
    """Use only the official zip hash in the lock-installed Electron package."""
    package_folder=Path(package_folder)
    if read_json(package_folder/"package.json").get("version")!=expected_version:
        raise RuntimeError("Electron package version differs from lock")
    name=f"electron-v{expected_version}-win32-x64.zip"
    expected=read_json(package_folder/"checksums.json").get(name)
    with Path(archive).open("rb") as file:
        digest=hashlib.file_digest(file,"sha256").hexdigest()
    if not expected or digest!=expected:
        raise RuntimeError("Electron archive checksum mismatch")
    dist=package_folder/"dist"
    dist.mkdir(exist_ok=False)
    with zipfile.ZipFile(archive) as z:
        for entry in z.infolist():
            if (not (dist/entry.filename).resolve().is_relative_to(dist.resolve()) or
                (entry.external_attr>>16)&0o170000==0o120000):
                raise RuntimeError("Unsafe Electron archive entry")
        z.extractall(dist)
    (package_folder/"path.txt").write_text("electron.exe",encoding="ascii")


def check_electron(desktop):
    lock=read_json(desktop/"package-lock.json")["packages"]["node_modules/electron"]["version"]
    folder=desktop/"node_modules/electron"
    if (read_json(folder/"package.json") or {}).get("version")!=lock:
        raise RuntimeError("Installed Electron package differs from lock")
    if not (folder/"dist/electron.exe").is_file() or (folder/"dist/version").read_text().strip().lstrip("v")!=lock:
        raise RuntimeError("Electron native binary missing or wrong version")
    return lock


def public_summary(report):
    # Fixed keys / booleans / counts only: no raw diagnostics, paths, IDs or user config.
    rows=report["steps"]
    contract=rows["s0_native"].get("contract",{})
    flags=("commandExact","cwdExact","sessionExact","operationIdentity","requestIdentity","preExecution","effect")
    # Field names are from the isolated fixture's schema, not field values.
    def keys(values):
        return [v for v in values if isinstance(v,str) and re.fullmatch(r"[A-Za-z0-9_-]{1,80}",v)][:80]
    asks=[]
    for row in contract.get("checks",[]):
        query=row.get("pendingPermission",{})
        correlation=row.get("correlation",{})
        asks.append({"decision":row.get("decision"),**{k:row.get(k) for k in flags},
            "event_fields":keys(row.get("fields",[])),"metadata_fields":keys(row.get("metadataFields",[])),
            "source_fields":keys(row.get("sourceFields",[])),"envelope_fields":keys(row.get("envelopeFields",[])),
            "pending_fields":keys(query.get("fields",[])),"pending_source_fields":keys(query.get("sourceFields",[])),
            "pending_metadata_fields":keys(query.get("metadataFields",[])),"pending_same_request":query.get("sameRequest"),"pending_http_status":query.get("httpStatus"),
            "pending_command_exact":query.get("commandExact"),"pending_cwd_exact":query.get("cwdExact"),"pending_operation_identity":query.get("operationIdentity"),
            "tool_candidates":correlation.get("candidateCount"),"source_matches":correlation.get("exactSourceMatches"),
            "tool_input_fields":keys(correlation.get("inputFields",[])),
            "candidate_tool_fields":keys(correlation.get("candidateToolFields",[])),"candidate_input_fields":keys(correlation.get("candidateInputFields",[])),
            "tool_input_command_exact":correlation.get("inputCommandExact"),"tool_input_cwd_exact":correlation.get("inputCwdExact")})
    cleanup=contract.get("cleanup",{})
    return {"commit":report.get("commit"),"overall":report.get("overall"),
        "steps":{k:v["status"] for k,v in rows.items()},
        "node_dependencies":{k:rows["node_deps"].get(k) for k in ("mode","failure_kind","lock_validated","electron_version","bundle_verified","offline_ci_verified","native_dependency_smoke","locked_packages")},
        "s0":{"result":contract.get("result","NOT_RUN"),"api_version_verified":contract.get("apiVersionVerified"),
              "asks":asks,"cleanup":{k:cleanup.get(k) for k in ("confirmed","identityVerified","launcherMatches",
                    "hostDiffersFromLauncher","launcherClosed","chainLength","activeProcesses","jobState")}},
        "s2_job":[{k:e.get(k) for k in ("case","launcher","identity_verified","launcher_matches","creation_times_match",
                       "host_differs_from_launcher","chain_length","launcher_exited","host_exited","confirmed_exit","active_processes","generations","rejected_before_spawn")}
                  for e in rows["s2_job"].get("process_tree",[])],
        "task_locks":{k:v["verified"] for k,v in report.get("task_lock_assertions",{}).items()}}


def read_json(path):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


def put_json(path, value):
    temporary=path.with_suffix(".tmp")
    temporary.write_text(json.dumps(value,ensure_ascii=False,indent=2),encoding="utf-8")
    os.replace(temporary,path)


def overall(steps):
    states=[row["status"] for row in steps.values()]
    if "FAIL" in states:
        return "FAIL"
    if any(state!="PASS" for state in states):
        return "BLOCKED"
    return "PASS"


class Validation:
    def __init__(self, options=None):
        self.options=options or argparse.Namespace(node_offline=False,npm_cache=None,electron_zip=None,dependency_proxy=False,node_dependency_bundle=None)
        self.output=ROOT/"validation-reports"/"windows-p0"/(dt.datetime.now().strftime("%Y%m%d-%H%M%S")+"-"+uuid.uuid4().hex[:8])
        self.output.mkdir(parents=True)
        self.logs=self.output/"logs"
        self.logs.mkdir()
        self.sandbox=Path(tempfile.mkdtemp(prefix="lca-p0-validation-"))
        self.checkout=self.sandbox/"repo"
        self.artifacts=self.sandbox/"test-results"
        self.artifacts.mkdir()
        self.env=clean_environment(self.sandbox)
        self.replacements=[(str(ROOT),"<checkout>"),(str(self.sandbox),"<isolated>"),(str(Path.home()),"<user-home>")]
        self.replacements += [(os.environ.get(key,""),"<user-profile>") for key in ("USERPROFILE","APPDATA","LOCALAPPDATA","TEMP","TMP")]
        self.report={"schema_version":1,"started_at":stamp(),"finished_at":None,"branch":None,"commit":None,
                     "windows":{"platform":platform.system(),"release":platform.release(),"version":platform.version(),"machine":platform.machine()},
                     "versions":{},"steps":{name:{"title":title,"status":"NOT_RUN"} for name,title in STEPS.items()},
                     "overall":"BLOCKED","merge_ready":False,"scope":"S0-S2 Windows candidate evidence only; native S1 implementation and S3-S5 are not certified"}
        self.uncertain=False
        self.save()

    def save(self):
        self.report["overall"]="BLOCKED" if self.report.get("interrupted") or self.report.get("runner_error") else overall(self.report["steps"])
        put_json(self.output/"report.json",self.report)

    def log(self, name, value):
        text=redact(value,self.replacements)
        if len(text)>MAX_LOG:
            text=text[:MAX_LOG//2]+"\n<log truncated>\n"+text[-MAX_LOG//2:]
        (self.logs/(name+".log")).write_text(text,encoding="utf-8")
        return "logs/"+name+".log"

    def mark(self, name, status, **details):
        row=self.report["steps"][name]
        row.update(status=status, **details)
        self.save()
        print(f"[{status}] {name}: {row['title']}",flush=True)

    def check(self, name, condition, reason=None):
        self.mark(name,"PASS" if condition else "FAIL",**({"error":reason} if reason and not condition else {}))
        return condition

    def probe(self, args, cwd=ROOT):
        result=subprocess.run(args,cwd=cwd,env=self.env,stdout=subprocess.PIPE,stderr=subprocess.STDOUT,timeout=30)
        if result.returncode:
            raise RuntimeError("preflight command failed ("+str(result.returncode)+"): "+result.stdout.decode("utf-8",errors="replace")[:2000])
        return result.stdout.decode("utf-8",errors="replace").strip()

    def preflight(self):
        try:
            self.report["versions"]["python"]=platform.python_version()
            if os.name!="nt":
                raise RuntimeError("Not Windows; native acceptance must not be simulated")
            if platform.machine().lower() not in {"amd64","x86_64"}:
                raise RuntimeError("Pinned native runtime requires Windows x64")
            if sys.version_info < (3,11):
                raise RuntimeError("Python >=3.11 required; recommend 3.12 x64")
            git=shutil.which("git",path=self.env.get("PATH"))
            uv=shutil.which("uv",path=self.env.get("PATH"))
            node=shutil.which("node",path=self.env.get("PATH"))
            ps=shutil.which("powershell.exe",path=self.env.get("PATH"))
            npm=shutil.which("npm.cmd",path=self.env.get("PATH")) or shutil.which("npm",path=self.env.get("PATH"))
            if git:
                self.report.update(branch=self.probe([git,"branch","--show-current"]),commit=self.probe([git,"rev-parse","HEAD"]))
                self.report["versions"]["git"]=self.probe([git,"--version"])
            if node:
                self.report["versions"]["node"]=self.probe([node,"--version"])
            if uv:
                self.report["versions"]["uv"]=self.probe([uv,"--version"])
            missing=[name for name,value in (("Git",git),("uv",uv),("Node.js",node),("Windows PowerShell",ps),("npm",npm)) if not value]
            if missing:
                raise RuntimeError("Missing tools: "+", ".join(missing))
            # Invoke npm via Node directly, avoiding cmd.exe/shell quoting and profiles.
            npm_cli=Path(npm).parent/"node_modules"/"npm"/"bin"/"npm-cli.js"
            if not npm_cli.is_file():
                npm_cli=Path(node).parent/"node_modules"/"npm"/"bin"/"npm-cli.js"
            if not npm_cli.is_file():
                raise RuntimeError("Bundled npm-cli.js not found beside Node or npm; use official Node Windows install")
            self.git,self.uv,self.node,self.ps,self.npm=git,uv,node,ps,[node,str(npm_cli)]
            branch,commit=self.report["branch"],self.report["commit"]
            node_version=self.report["versions"]["node"]
            self.report["versions"]["npm"]=self.probe(self.npm+["--version"])
            match=re.match(r"v(\d+)\.(\d+)",node_version)
            if not match or not (int(match[1])>22 or (int(match[1])==22 and int(match[2])>=12)):
                raise RuntimeError("Node.js 22.12+ required (Node 22 LTS recommended)")
            if branch!=BRANCH or not re.fullmatch("[0-9a-f]{40}",commit):
                raise RuntimeError("Checkout branch "+BRANCH+" before starting validation")
            if self.probe([git,"status","--porcelain","--untracked-files=no"]):
                raise RuntimeError("Tracked working tree dirty: commit/stash your own changes or use a fresh clone")
            self.mark("preflight","PASS")
            return True
        except (OSError,RuntimeError,subprocess.SubprocessError) as exc:
            self.mark("preflight","FAIL",error=redact(exc,self.replacements))
            return False

    def export(self):
        try:
            archive=self.sandbox/"commit.zip"
            # Exactly HEAD, never untracked code or real .git/config/hooks.
            subprocess.run([self.git,"archive","--format=zip","--output="+str(archive),self.report["commit"]],
                           cwd=ROOT,env=self.env,check=True,timeout=60,stdout=subprocess.PIPE,stderr=subprocess.PIPE)
            self.checkout.mkdir()
            with zipfile.ZipFile(archive) as z:
                for info in z.infolist():
                    target=(self.checkout/info.filename).resolve()
                    if not target.is_relative_to(self.checkout.resolve()) or (info.external_attr>>16)&0o170000==0o120000:
                        raise RuntimeError("Unsafe archive entry")
                z.extractall(self.checkout)
            # Use the committed Windows Job implementation for every child step.
            sys.path.insert(0,str(self.checkout))
            from agent.tools.windows_job import WindowsJob
            self.job_type=WindowsJob
            self.env.update(UV_PROJECT_ENVIRONMENT=str(self.checkout/".venv"),
                            PATH=str(self.checkout/".venv"/"Scripts")+os.pathsep+self.env.get("PATH",""))
            self.python=str(self.checkout/".venv"/"Scripts"/"python.exe")
            self.mark("export","PASS")
            return True
        except Exception as exc:
            self.mark("export","FAIL",error=redact(exc,self.replacements))
            return False

    def command(self,name,args,timeout=300,cwd=None,extra_env=None,postcheck=None):
        if self.uncertain:
            self.mark(name,"NOT_RUN",error="Previous validation process cleanup unconfirmed")
            return False
        print(f"[RUN] {name} (timeout {timeout}s)",flush=True)
        start=time.monotonic()
        proc=job=None
        output=b""
        timed_out=False
        clean=False
        exception=None
        try:
            # Assign the suspended process before any fixture or child can run.
            proc=subprocess.Popen(args,cwd=cwd or self.checkout,env={**self.env,**(extra_env or {})},
                  stdout=subprocess.PIPE,stderr=subprocess.STDOUT,stdin=subprocess.DEVNULL,
                  creationflags=subprocess.CREATE_NO_WINDOW|subprocess.CREATE_NEW_PROCESS_GROUP|4)
            job=self.job_type(proc.pid)
            job.resume(proc.pid)
            try:
                output,_=proc.communicate(timeout=timeout)
            except subprocess.TimeoutExpired:
                timed_out=True
            except KeyboardInterrupt:
                exception="Interrupted by operator"
        except Exception as exc:
            exception=type(exc).__name__+": "+str(exc)
        finally:
            if proc is None:
                clean=True  # no process created
            elif job is None:
                try:
                    proc.kill()  # suspended, no descendants
                    proc.wait(timeout=5)
                    clean=True
                except (OSError,subprocess.SubprocessError):
                    clean=False
            else:
                try:
                    job.terminate_and_wait_sync()
                    clean=job.last_cleanup.get("confirmed_exit") is True and job.last_cleanup.get("active_processes")==0
                except Exception as exc:
                    exception="Job cleanup: "+type(exc).__name__+": "+str(exc)
                finally:
                    job.close()
                try:
                    tail,_=proc.communicate(timeout=5)
                    if not output:
                        output=tail or b""
                except (OSError,subprocess.SubprocessError):
                    clean=False
            if not clean:
                self.uncertain=True
        log=self.log(name,output.decode("utf-8",errors="replace"))
        status="PASS" if proc is not None and proc.returncode==0 and not timed_out and not exception and clean else "FAIL"
        details={"exit_code":proc.returncode if proc else None,"elapsed_seconds":round(time.monotonic()-start,2),
                 "log":log,"timed_out":timed_out,"validation_job_cleanup":{"confirmed":clean,"active_processes":job.last_cleanup.get("active_processes") if job else None}}
        if status=="PASS" and postcheck:
            try:
                details.update(postcheck())
            except Exception as exc:
                status="FAIL"
                details["failure_kind"]="dependency_input_or_integrity"
                details["error"]=redact(exc,self.replacements)
        if exception:
            details["error"]=redact(exception,self.replacements)
        elif timed_out:
            details["error"]="Step exceeded timeout; validation Job cleanup attempted"
        elif status=="FAIL":
            details.setdefault("error","Nonzero exit or unconfirmed validation Job cleanup")
        self.mark(name,status,**details)
        return status=="PASS"

    def cases(self,name,rows):
        safe=[]
        for row in rows:
            status=row.get("status","NOT_RUN")
            safe.append({"name":redact(row.get("name","unknown"),self.replacements),
                         "status":status if status in {"PASS","FAIL","SKIP","NOT_RUN"} else "NOT_RUN",
                         **({"reason":redact(row["reason"],self.replacements)} if "reason" in row else {})})
        step=self.report["steps"][name]
        step["cases"]=safe
        step["counts"]={status:sum(row["status"]==status for row in safe) for status in ("PASS","FAIL","SKIP","NOT_RUN")}
        if not safe or any(row["status"] in {"FAIL","NOT_RUN"} or (row["status"]=="SKIP" and row["name"] not in EXPECTED_SKIP) for row in safe):
            if step["status"]=="PASS":
                step.update(status="FAIL",error="Missing, failed or unexpectedly skipped test cases")
        self.save()

    def python_tests(self,name,modules,timeout):
        result=self.artifacts/(name+".json")
        self.command(name,[self.python,str(self.checkout/"scripts/validation/windows_p0_unittest.py"),str(result),*modules],timeout)
        data=read_json(result)
        if self.report["steps"][name]["status"]!="NOT_RUN":
            self.cases(name,data.get("cases",[]) if isinstance(data,dict) else [])

    def install_node_bundle(self, opts):
        row=self.report["steps"]["node_deps"]
        row.update(mode="offline-bundle",lock_validated=False,bundle_verified=False,
                   offline_ci_verified=False,native_dependency_smoke=False)
        if opts.npm_cache or opts.electron_zip or opts.dependency_proxy:
            self.mark("node_deps","FAIL",failure_kind="dependency_input_or_integrity",
                      error="Bundle mode cannot be combined with npm cache, Electron ZIP or proxy options")
            return False
        bundle=opts.node_dependency_bundle.resolve()
        self.replacements.append((str(bundle),"<offline-bundle>"))
        def summary():
            log=self.logs/"node_deps.log"
            rows=[line.removeprefix("NODE_OFFLINE_SUMMARY ") for line in log.read_text(encoding="utf-8").splitlines()
                  if line.startswith("NODE_OFFLINE_SUMMARY ")]
            return json.loads(rows[-1]) if len(rows)==1 else {}
        def verify_installed():
            data=summary()
            actual=check_electron(self.checkout/"desktop")
            fields=("lock_validated","bundle_verified","offline_ci_verified","native_dependency_smoke")
            if (data.get("status")!="PASS" or any(data.get(k) is not True for k in fields)
                    or data.get("electron_version")!=actual or not isinstance(data.get("locked_packages"),int)
                    or data["locked_packages"] <= 0):
                raise RuntimeError("Missing/invalid dependency bundle acceptance evidence")
            return {k:data[k] for k in (*fields,"electron_version","locked_packages")}
        cmd=[sys.executable,str(self.checkout/"scripts/validation/node_offline_bundle.py"),"install",
             "--bundle",str(bundle),"--desktop",str(self.checkout/"desktop"),
             "--work",str(self.sandbox/"offline-node-import"),"--node",self.node,"--npm-cli",self.npm[1]]
        if self.command("node_deps",cmd,1200,postcheck=verify_installed):
            return True
        try:
            kind=summary().get("failure_kind")
            if kind in {"cache_miss","dependency_input_or_integrity","lock_invalid","environment",
                        "unreviewed_lifecycle","install_or_cleanup","cleanup_unconfirmed"}:
                row["failure_kind"]=kind
        except (OSError,ValueError):
            pass
        if not row.get("failure_kind"):
            row["failure_kind"]="install_or_cleanup"
        self.save()
        return False

    def install_node(self):
        if self.uncertain:
            self.mark("node_deps","NOT_RUN",error="Previous validation process cleanup unconfirmed")
            return False
        opts=self.options
        if getattr(opts,"node_dependency_bundle",None):
            return self.install_node_bundle(opts)
        mode="offline-cache" if opts.node_offline else "prefer-offline"
        row=self.report["steps"]["node_deps"]
        row.update(mode=mode,lock_validated=False)
        try:
            if opts.npm_cache:
                self.replacements.append((str(Path(opts.npm_cache).resolve()),"<npm-cache>"))
                copy_cache(opts.npm_cache,self.env["NPM_CONFIG_CACHE"])
            if opts.node_offline and not opts.electron_zip:
                raise RuntimeError("Offline mode requires a verified Electron Windows x64 zip")
            env={}
            if opts.dependency_proxy:
                # Only this install step receives the explicitly requested proxy.
                for k,v in os.environ.items():
                    if k.upper() in {"HTTP_PROXY","HTTPS_PROXY","NO_PROXY","ALL_PROXY"} and v:
                        env[k.upper()]=v
                        self.replacements.append((v,"<dependency-proxy>"))
                env["ELECTRON_GET_USE_PROXY"]="1"
            if opts.electron_zip:
                self.replacements.append((str(Path(opts.electron_zip).resolve()),"<electron-archive>"))
                env["ELECTRON_SKIP_BINARY_DOWNLOAD"]="1"
            cmd=self.npm+["--prefix","desktop","ci","--no-audit","--no-fund",
                          "--offline" if opts.node_offline else "--prefer-offline",
                          "--fetch-retries=2","--fetch-timeout=60000"]
            def verify_installed():
                desktop=self.checkout/"desktop"
                if opts.electron_zip:
                    expected=read_json(desktop/"package-lock.json")["packages"]["node_modules/electron"]["version"]
                    # Copy into our temp space, then hash/extract the isolated copy.
                    archive=self.sandbox/"electron-offline.zip"
                    shutil.copyfile(opts.electron_zip,archive)
                    stage_electron_zip(desktop/"node_modules/electron",archive,expected)
                version=check_electron(desktop)
                return {"lock_validated":True,"electron_version":version}
            if not self.command("node_deps",cmd,1200,extra_env=env,postcheck=verify_installed):
                log=self.logs/"node_deps.log"
                output=log.read_text(encoding="utf-8") if log.exists() else ""
                if not row.get("failure_kind"):
                    row["failure_kind"]="cache_miss" if re.search(r"ENOTCACHED|cache mode is 'only-if-cached'",output,re.I) else (
                        "network" if re.search(r"ENETUNREACH|ENOTFOUND|ECONNRESET|ETIMEDOUT|EAI_AGAIN|ECONNREFUSED|CERT_|socket hang up|network request",output,re.I) else "install_or_cleanup")
                self.save()
                return False
            return True
        except Exception as exc:
            self.mark("node_deps","FAIL",failure_kind="dependency_input_or_integrity",error=redact(exc,self.replacements))
            return False

    def run(self):
        if not self.preflight() or not self.export():
            return
        python_ok=self.command("python_deps",[self.uv,"sync","--locked","--python",sys.executable],900)
        if python_ok:
            try:
                self.report["versions"]["python_venv"]=self.probe([self.python,"--version"],cwd=self.checkout)
            except (OSError,RuntimeError,subprocess.SubprocessError) as exc:
                python_ok=False
                self.mark("python_deps","FAIL",error="Isolated Python unavailable: "+redact(exc,self.replacements))
        node_ok=self.install_node()
        native_ok=self.command("opencode",[self.ps,"-NoProfile","-NonInteractive","-ExecutionPolicy","Bypass","-File",
                                           str(self.checkout/"scripts/dev/prepare-opencode.ps1")],300)
        binary=self.checkout/"build/opencode-runtime/opencode.exe"
        pinned=read_json(self.checkout/"scripts/validation/opencode/version-lock.json") or {}
        self.report["versions"]["opencode"]={"pinned":pinned.get("version"),"hash_verified":False,"native_api_version_verified":False}
        if native_ok:
            try:
                lock=read_json(self.checkout/"scripts/validation/opencode/version-lock.json")
                actual=hashlib.sha256(binary.read_bytes()).hexdigest() if binary.is_file() else None
                license_file=binary.parent/"LICENSE"
                license_hash=hashlib.sha256(license_file.read_bytes()).hexdigest() if license_file.is_file() else None
                self.report["versions"]["opencode"]={"pinned":lock["version"],"executable_sha256":actual,"license_sha256":license_hash,
                                                     "hash_verified":actual==lock["executable_sha256"] and license_hash==lock["license_sha256"],
                                                     "native_api_version_verified":False}
                native_ok=self.report["versions"]["opencode"]["hash_verified"]
            except (OSError,TypeError,KeyError):
                native_ok=False
            if not native_ok:
                self.mark("opencode","FAIL",error="Pinned executable or license mismatch")
        # S0 is independent of node dependency installation.
        self.command("s0_parser",[self.node,"--test","--test-reporter=tap","scripts/validation/opencode/native-shell-contract.test.cjs"],60)
        if self.report["steps"]["s0_parser"]["status"]!="NOT_RUN":
            parsed=[]
            for line in (self.logs/"s0_parser.log").read_text(encoding="utf-8").splitlines():
                match=re.match(r"^(ok|not ok) \d+ - (.+)$",line)
                if match:
                    parsed.append({"name":match[2].split(" # ")[0],"status":"SKIP" if "# SKIP" in line.upper() else "PASS" if match[1]=="ok" else "FAIL"})
            self.cases("s0_parser",parsed)
        if python_ok and native_ok and self.report["steps"]["s0_parser"]["status"]=="PASS":
            contract=self.artifacts/"contract.json"
            self.command("s0_native",[self.node,"scripts/validation/opencode/native-shell-contract.cjs",str(binary)],240,
                         extra_env={"LCA_P0_PYTHON":self.python,"LCA_P0_CONTRACT_REPORT":str(contract)})
            data=read_json(contract)
            row=self.report["steps"]["s0_native"]
            if isinstance(data,dict):
                # Only explicit fixture evidence is shared, never the raw SSE or config.
                row["contract"]={key:data[key] for key in ("runtime","platform","result","apiVersion","apiVersionVerified","session","checks","cleanup","error") if key in data}
                self.report["versions"]["opencode"]["native_api_version_verified"]=data.get("apiVersionVerified") is True
                valid_checks=data.get("checks",[])
                valid_contract=(data.get("result")=="PASS" and data.get("apiVersionVerified") is True and data.get("cleanup",{}).get("confirmed") is True
                    and len(valid_checks)==3 and [c.get("decision") for c in valid_checks]==["reject","once","reject"]
                    and all(all(c.get(k) is True for k in ("commandExact","cwdAbsolute","cwdExact","sessionExact","operationIdentity","requestIdentity","preExecution","effect")) for c in valid_checks))
                if row["status"]=="PASS" and not valid_contract:
                    row.update(status="FAIL",error="Incomplete native contract or cleanup evidence")
            elif row["status"]=="PASS":
                row.update(status="FAIL",error="Native contract report missing")
            if row["status"]!="NOT_RUN":
                observed=data.get("checks",[]) if isinstance(data,dict) else []
                required=("commandExact","cwdAbsolute","cwdExact","sessionExact","operationIdentity","requestIdentity","preExecution","effect")
                native_cases=[]
                for index,label in enumerate(("reject-before-execution","approve-once","repeat-same-command-requires-new-approval")):
                    item=observed[index] if index<len(observed) else None
                    native_cases.append({"name":label,"status":"NOT_RUN" if item is None else "PASS" if all(item.get(k) is True for k in required) else "FAIL"})
                native_cases.append({"name":"native-host-cleanup-receipt","status":"NOT_RUN" if not isinstance(data,dict) else "PASS" if data.get("cleanup",{}).get("confirmed") is True else "FAIL"})
                self.cases("s0_native",native_cases)
            self.save()
        if python_ok:
            self.python_tests("s1_python",PY_S1,360)
            self.python_tests("s2_job",["test_opencode_host"],420)
            row=self.report["steps"]["s2_job"]
            if row["status"]!="NOT_RUN":
                evidence=[]
                for line in (self.logs/"s2_job.log").read_text(encoding="utf-8").splitlines():
                    if "P0_JOB_EVIDENCE " in line:
                        try:evidence.append(json.loads(line.split("P0_JOB_EVIDENCE ",1)[1]))
                        except ValueError:pass
                row["process_tree"]=evidence
                owned=[e for e in evidence if e.get("case")!="invalid_owner"]
                if row["status"]=="PASS" and (len(evidence)!=6 or len(owned)!=5
                    or not any(e.get("case")=="invalid_owner" and e.get("rejected_before_spawn") is True for e in evidence)
                    or not any(e.get("launcher")=="trampoline" and e.get("host_differs_from_launcher") is True for e in owned)
                    or any(not e.get("confirmed_exit") or e.get("active_processes")!=0 or e.get("identity_verified") is not True
                           or e.get("creation_times_match") is not True or e.get("launcher_exited") is not True
                           or e.get("host_exited") is not True or len(e.get("generations",{}))!=3
                           or not all(e["generations"].values()) for e in owned)):
                    row.update(status="FAIL",error="Three-generation exit receipts missing")
                self.save()
            self.python_tests("s2_python",PY_S2,900)
        if node_ok:
            self.command("typescript",self.npm+["--prefix","desktop","run","typecheck"],300)
            ts_result=self.artifacts/"vitest.json"
            self.command("ts_tests",[self.node,"node_modules/vitest/vitest.mjs","run","--maxWorkers=1","--fileParallelism=false",
                         "--reporter=default","--reporter=json","--outputFile.json="+str(ts_result),
                         *["electron/"+name+".test.ts" for name in TS_TESTS]],600,cwd=self.checkout/"desktop")
            data=read_json(ts_result)
            if self.report["steps"]["ts_tests"]["status"]!="NOT_RUN":
                cases=[]
                for suite in (data or {}).get("testResults",[]):
                    for case in suite.get("assertionResults",[]):
                        cases.append({"name":case.get("fullName",case.get("title","unknown")),
                                      "status":{"passed":"PASS","failed":"FAIL","pending":"SKIP","skipped":"SKIP","todo":"SKIP"}.get(case.get("status"),"NOT_RUN")})
                self.cases("ts_tests",cases)
            built=self.command("electron_build",self.npm+["--prefix","desktop","run","build"],600)
            if built and python_ok and native_ok:
                self.command("electron_mock",[self.node,"scripts/validation/opencode/desktop-live.cjs","--mock"],900)
                data=read_json(self.checkout/"validation-reports/v2-opencode-desktop-mock.json")
                row=self.report["steps"]["electron_mock"]
                if isinstance(data,dict):
                    row["electron"]={k:data[k] for k in ("status","mock","checks","diagnostic","elapsed_ms") if k in data}
                if row["status"]=="PASS" and (not data or data.get("status")!="PASS" or data.get("mock") is not True or not data.get("checks")):
                    row.update(status="FAIL",error="Electron mock acceptance report missing or non-PASS")
                self.save()

    def finish(self):
        # Redact any diagnostic strings embedded in structured test evidence too.
        self.report["finished_at"]=stamp()
        for row in self.report["steps"].values():
            if row["status"]=="NOT_RUN" and "error" not in row:
                row["error"]="Prerequisite failed or execution stopped"
        # Record actual lock tests separately from validation runner process ownership.
        self.report["task_lock_evidence"]=[
            {"name":case["name"],"status":case["status"]}
            for name in ("s2_python","ts_tests") for case in self.report["steps"][name].get("cases",[])
            if re.search(r"lock|lease|ownership|cleanup.failure|retains",case["name"],re.I)
        ]
        states={case["name"]:case["status"] for case in self.report["steps"]["s2_python"].get("cases",[])}
        required_lock_tests={
            "retained_on_cleanup_failure":"test_engine_lease.EngineLeaseTests.test_cleanup_failure_retains_lease_and_blocks_next_execution",
            "next_execution_blocked":"test_engine_lease.EngineLeaseTests.test_cleanup_failure_retains_lease_and_blocks_next_execution",
            "orphan_not_reclaimed":"test_engine_lease.EngineLeaseTests.test_orphan_is_not_reclaimed",
            "normal_cross_process_exclusion_and_release":"test_engine_lease.EngineLeaseTests.test_cross_process_exclusion",
            "scheduler_guard":"test_engine_lease.EngineLeaseTests.test_scheduler_guard_distinguishes_active_and_startup_or_retained_lock",
        }
        self.report["task_lock_assertions"]={key:{"verified":True if states.get(test)=="PASS" else False if states.get(test)=="FAIL" else None,
                                                   "test":test,"status":states.get(test,"NOT_RUN")} for key,test in required_lock_tests.items()}
        def scrub(value):
            if isinstance(value,str):return redact(value,self.replacements)
            if isinstance(value,list):return [scrub(v) for v in value]
            if isinstance(value,dict):return {k:scrub(v) for k,v in value.items()}
            return value
        self.report=scrub(self.report)
        self.save()
        lines=["# Windows P0 validation", "",f"Commit: {self.report['commit']}",f"Branch: {self.report['branch']}",
               f"Overall: **{self.report['overall']}**", "", "This does not authorize merging main or certify native S1 / S3–S5.", "",
               "| Step | Status | Details |","|---|---|---|"]
        for name,row in self.report["steps"].items():
            detail=row.get("error","")
            if "counts" in row:detail+=" "+str(row["counts"])
            if "log" in row:detail+=" "+row["log"]
            lines.append(f"| {name} | {row['status']} | {detail.replace('|','/').replace(chr(10),' ')} |")
        lines += ["","## Environment", "", "\x60\x60\x60json",json.dumps({"windows":self.report["windows"],"versions":self.report["versions"]},indent=2),"\x60\x60\x60",
                 "", "See report.json for per-case statuses, S0 event evidence, three-generation receipts and lock evidence.",
                 "Share only the generated p0-validation.zip; never share the isolated working tree or raw runtime directories."]
        for heading,evidence in (
            ("Native permission contract",self.report["steps"]["s0_native"].get("contract",{"result":"NOT_RUN"})),
            ("Native Job process-tree evidence",self.report["steps"]["s2_job"].get("process_tree",[])),
            ("Task lock assertions",self.report["task_lock_assertions"]),
        ):
            lines+=["","## "+heading,"","```json",json.dumps(evidence,ensure_ascii=False,indent=2),"```"]
        (self.output/"report.md").write_text("\n".join(lines)+"\n",encoding="utf-8")
        with zipfile.ZipFile(self.output/"p0-validation.zip","w",zipfile.ZIP_DEFLATED) as z:
            for file in [self.output/"report.json",self.output/"report.md",*sorted(self.logs.glob("*.log"))]:
                z.write(file,file.relative_to(self.output))
        summary=public_summary(self.report)
        put_json(self.output/"summary.json",summary)
        print("P0_REDACTED_SUMMARY "+json.dumps(summary,ensure_ascii=True,separators=(",",":")),flush=True)
        print("Report:",self.output/"p0-validation.zip",flush=True)
        print("Manual feedback: summary.json (or copy P0_REDACTED_SUMMARY line)",flush=True)
        print("Isolated work directory (local only; not in the share bundle):",self.sandbox,flush=True)
        return 0 if self.report["overall"]=="PASS" else 1


def main():
    if sys.version_info < (3,11):
        print("Python >=3.11 required; recommend 3.12 x64",file=sys.stderr)
        return 2
    parser=argparse.ArgumentParser()
    parser.add_argument("--node-offline",action="store_true",help="npm cache only; requires --electron-zip")
    parser.add_argument("--node-dependency-bundle",type=Path,help="verified public dependency bundle; no network in Node install")
    parser.add_argument("--npm-cache",type=Path,help="existing npm cache root, copied into fresh isolated cache")
    parser.add_argument("--electron-zip",type=Path,help="official Windows x64 Electron ZIP; verified against lock-installed checksums")
    parser.add_argument("--dependency-proxy",action="store_true",help="explicitly inherit HTTP(S)/ALL/NO_PROXY for npm install only")
    validation=Validation(parser.parse_args())
    try:
        validation.run()
    except KeyboardInterrupt:
        validation.report["interrupted"]=True
    except Exception as exc:
        validation.report["runner_error"]=redact(type(exc).__name__+": "+str(exc),validation.replacements)
    return validation.finish()


if __name__ == "__main__":
    raise SystemExit(main())
