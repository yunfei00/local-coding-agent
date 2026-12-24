"""S0-B isolated fixture broker. NEVER enable as a production shell service.

The only accepted commands are the exact synthetic fixtures generated here.
No caller-controlled arbitrary command is executable. Separate admin and tool
tokens, a single admitted session, one-time tool identity, immutable invocation.
"""
from __future__ import annotations

import argparse
from dataclasses import dataclass
import hashlib
import hmac
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import queue
import re
import shlex
import signal
import subprocess
import sys
import threading
import time

REPO = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(REPO))
from agent.tools.windows_job import WindowsJob
from agent.tools.windows_process_identity import creation_identity

FIXTURE = """import sys,time
from pathlib import Path
mode=sys.argv[1]
if mode=="success":
    print("S0B_STDOUT",flush=True)
    print("S0B_STDERR",file=sys.stderr,flush=True)
    Path("approved-marker.txt").write_text("yes")
    sys.exit(7)
if mode=="slow":
    print("S0B_STREAM",flush=True)
    time.sleep(12)
    Path("late-marker.txt").write_text("unexpected")
"""


def fixtures(root: Path):
    # Explicit platform shell; a direct exact command string, NOT a lookup to
    # different executable arguments after authorization.
    python = str(Path(getattr(sys, "_base_executable", sys.executable)).resolve())
    quote = (lambda s: '"' + s + '"') if os.name == "nt" else shlex.quote
    prefix = quote(python) + " -u fixture.py "
    return {
        "success": {"command": prefix+"success", "workdir": str(root), "timeout": 5000},
        "timeout": {"command": prefix+"slow", "workdir": str(root), "timeout": 650},
        "cancel": {"command": prefix+"slow", "workdir": str(root), "timeout": 10000},
        "denied": {"command": "echo denied > denied-marker.txt", "workdir": str(root), "timeout": 5000},
    }


@dataclass(frozen=True)
class Invocation:
    command: str
    cwd: str
    timeout: int
    session: str
    message: str
    call: str
    agent: str

    @property
    def key(self):
        return (self.session,self.message,self.call)

    @property
    def digest(self):
        return hashlib.sha256(json.dumps(self.__dict__,sort_keys=True,separators=(",",":")).encode()).hexdigest()


def identity(body):
    fields=("sessionID","messageID","callID","agent")
    values=tuple(body.get(k) for k in fields)
    if not all(isinstance(v,str) and re.fullmatch(r"[A-Za-z0-9_.:-]{1,200}",v) for v in values):
        raise ValueError("identity")
    return values


class Broker:
    def __init__(self,root):
        self.root=root.resolve(strict=True)
        self.lock=threading.Lock()
        self.session=None
        self.ready=False
        self.available=True
        self.used={}
        self.cancelled=set()
        self.fixtures=fixtures(self.root)
        self.records=[]
        self.fixture=self.root/"fixture.py"
        # The caller must pass a fresh directory owned by this diagnostic.
        with self.fixture.open("x",encoding="utf-8") as f:
            f.write(FIXTURE)
        self.fixture_hash=hashlib.sha256(self.fixture.read_bytes()).digest()

    def admit(self,body):
        session=body.get("sessionID")
        if not isinstance(session,str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,200}",session):
            raise ValueError("session")
        with self.lock:
            if self.session is not None or not self.ready:
                raise ValueError("not ready or already admitted")
            self.session=session

    def authorize(self,body):
        if set(body)!={"sessionID","messageID","callID","agent","command","cwd","timeout"}:
            raise ValueError("unexpected parameter")
        session,message,call,agent=identity(body)
        command,cwd,timeout=body.get("command"),body.get("cwd"),body.get("timeout")
        if not isinstance(command,str) or not isinstance(cwd,str) or not Path(cwd).is_absolute() or type(timeout) is not int:
            raise ValueError("parameters")
        canonical=Path(cwd).resolve(strict=True)
        if canonical!=self.root or not canonical.is_dir() or hashlib.sha256(self.fixture.read_bytes()).digest()!=self.fixture_hash:
            raise ValueError("workspace")
        inv=Invocation(command,str(canonical),timeout,session,message,call,agent)
        with self.lock:
            if not self.ready or not self.available or session!=self.session or inv.key in self.used or inv.key in self.cancelled:
                raise ValueError("not admitted or replay")
            stop=threading.Event()
            self.used[inv.key]=stop # consume even denied requests
            matching=next((k for k,v in self.fixtures.items() if k!="denied" and v=={"command":inv.command,"workdir":inv.cwd,"timeout":inv.timeout}),None)
            if matching is None:
                self.records.append({"case":"denied","state":"denied","identity":True,"spawned":False})
                raise ValueError("policy")
            record={"case":matching,"state":"running","identity":True,
                    "operation_fingerprint":hashlib.sha256(json.dumps(inv.key,separators=(",",":")).encode()).hexdigest(),"command_exact":True,"cwd_exact":True,
                    "timeout_exact":True,"same_invocation":False,"spawned":False,"stream":False}
            self.records.append(record)
        return inv, stop, record

    def cancel(self,body):
        session,message,call,_=identity(body)
        key=(session,message,call)
        with self.lock:
            if session!=self.session:
                raise ValueError("session")
            self.cancelled.add(key)
            if key in self.used:
                self.used[key].set()

    def stop_all(self):
        with self.lock:
            for event in self.used.values():
                event.set()

    def status(self):
        with self.lock:
            return {"ready":self.ready,"available":self.available,"admitted":self.session is not None,
                    "records":[dict(r) for r in self.records]}

    def execute(self,inv,stop,record,emit):
        proc=job=None
        readers=[]
        state="failed"
        clean=False
        approved=inv.digest
        output=queue.Queue()
        combined={"stdout":"","stderr":""}
        # Only required OS variables; broker/plugin tokens never inherited.
        env={k:v for k,v in os.environ.items() if k.upper() in
             {"SYSTEMROOT","WINDIR","SYSTEMDRIVE","TEMP","TMP","COMSPEC","PATHEXT","PATH","HOME","USERPROFILE","APPDATA","LOCALAPPDATA"}}
        env["PYTHONUTF8"]="1"
        try:
            if stop.is_set():
                state="cancelled"
                return
            # Freeze the approved command/cwd/timeout. No second caller input or
            # approval token supplied by model; approval happens in Python.
            if inv.digest!=approved:
                raise RuntimeError("invocation changed")
            opts={"cwd":inv.cwd,"shell":True,"stdin":subprocess.DEVNULL,
                  "stdout":subprocess.PIPE,"stderr":subprocess.PIPE,"env":env}
            if os.name=="nt":
                opts.update(executable=str(Path(os.environ["SystemRoot"])/"System32/cmd.exe"),
                            creationflags=subprocess.CREATE_NO_WINDOW|subprocess.CREATE_NEW_PROCESS_GROUP|4)
            else:
                opts.update(executable="/bin/sh",start_new_session=True)
            proc=subprocess.Popen(inv.command,**opts)
            if os.name=="nt":
                created=creation_identity(proc._handle)
                job=WindowsJob(proc.pid)
                if not job.contains(proc.pid):
                    raise RuntimeError("job membership")
                job.resume(proc.pid)
                record["windows_creation_bound"]=created>0
            record.update(spawned=True,same_invocation=inv.digest==approved)
            def read(pipe,kind):
                try:
                    while chunk:=os.read(pipe.fileno(),4096):
                        output.put((kind,chunk.decode("utf-8",errors="replace")))
                finally:
                    output.put((kind,None))
            readers=[threading.Thread(target=read,args=(pipe,kind),daemon=True)
                     for pipe,kind in ((proc.stdout,"stdout"),(proc.stderr,"stderr"))]
            for t in readers:t.start()
            deadline=time.monotonic()+inv.timeout/1000
            eof=set()
            while True:
                if stop.is_set():
                    state="cancelled";break
                if time.monotonic()>=deadline:
                    state="timeout";break
                if proc.poll() is not None and len(eof)==2:
                    state="exited";break
                try:
                    kind,chunk=output.get(timeout=.025)
                except queue.Empty:
                    continue
                if chunk is None:
                    eof.add(kind);continue
                if len(combined[kind])+len(chunk)>32768:
                    state="output_limit";break
                combined[kind]+=chunk
                record["stream"]=True
                try:emit({"type":kind,"text":chunk})
                except OSError:
                    stop.set()
        except Exception:
            state="failed"
        finally:
            try:
                if proc is None:
                    clean=True
                elif job is not None:
                    job.terminate_and_wait_sync()
                    proc.wait(timeout=5)
                    clean=job.last_cleanup.get("confirmed_exit") is True and job.last_cleanup.get("active_processes")==0
                    record["job_active_processes"]=job.last_cleanup.get("active_processes")
                elif os.name=="nt":
                    # Child remained suspended if job assignment failed.
                    proc.kill();proc.wait(timeout=5)
                    clean=True
                else:
                    # This restricted fixture starts no untrusted descendants.
                    # Linux group demo isn't a Windows Job proof or general sandbox.
                    if proc.poll() is None:
                        try:os.killpg(proc.pid,signal.SIGKILL)
                        except ProcessLookupError:pass
                    proc.wait(timeout=5)
                    clean=True
            except Exception:
                clean=False
            finally:
                if job is not None:job.close()
                for t in readers:t.join(timeout=2)
                if proc is not None and not any(t.is_alive() for t in readers):
                    for pipe in (proc.stdout,proc.stderr):
                        if pipe:pipe.close()
                if any(t.is_alive() for t in readers):clean=False
            if not clean:state="cleanup_unknown"
            record.update(state=state,cleanup=clean,exit_code=proc.returncode if proc is not None else None,
                          stdout_seen="S0B_STDOUT" in combined["stdout"],stderr_seen="S0B_STDERR" in combined["stderr"])
            try:emit({"type":"result","state":state,"exitCode":record["exit_code"],"cleanup":clean,
                      "stdout":combined["stdout"],"stderr":combined["stderr"]})
            except OSError:pass


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("--workspace",required=True,type=Path)
    args=parser.parse_args()
    if not args.workspace.is_absolute() or not args.workspace.is_dir() or any(args.workspace.iterdir()):
        parser.error("fresh absolute empty fixture workspace required")
    tool_token=os.environ.pop("S0B_TOOL_TOKEN", "")
    admin_token=os.environ.pop("S0B_ADMIN_TOKEN", "")
    if not (len(tool_token)==64 and len(admin_token)==64 and tool_token!=admin_token):
        parser.error("isolated tokens required")
    broker=Broker(args.workspace)

    class Handler(BaseHTTPRequestHandler):
        def setup(self):
            super().setup();self.connection.settimeout(25)
        def log_message(self,*_):pass
        def reply(self,status,value):
            data=json.dumps(value).encode()
            self.send_response(status);self.send_header("Content-Type","application/json")
            self.send_header("Content-Length",str(len(data)));self.end_headers();self.wfile.write(data)
        def do_POST(self):
            admin=self.path in {"/admit","/status","/disable","/enable","/fixtures"}
            expected=admin_token if admin else tool_token
            if not hmac.compare_digest(self.headers.get("Authorization",""),"Bearer "+expected):
                self.reply(401,{"error":"unauthorized"});return
            try:
                length=int(self.headers.get("Content-Length","0"))
                if not 0<length<=16384:raise ValueError("body")
                body=json.loads(self.rfile.read(length))
                if not isinstance(body,dict):raise ValueError("body")
                if self.path=="/ready":
                    if body!={"native_removed":True,"replacement_registered":True,"permission":"lca_broker_shell"}:raise ValueError("inventory")
                    with broker.lock:broker.ready=True
                    self.reply(200,{"ready":True})
                elif self.path=="/admit":
                    broker.admit(body);self.reply(200,{"admitted":True})
                elif self.path=="/status":self.reply(200,broker.status())
                elif self.path=="/fixtures":self.reply(200,broker.fixtures)
                elif self.path in {"/disable","/enable"}:
                    with broker.lock:broker.available=self.path=="/enable"
                    self.reply(200,{"available":broker.available})
                elif self.path=="/cancel":
                    broker.cancel(body);self.reply(200,{"cancelled":True})
                elif self.path=="/execute":
                    if not broker.available:
                        self.reply(503,{"error":"broker unavailable"});return
                    inv,stop,record=broker.authorize(body)
                    self.send_response(200);self.send_header("Content-Type","application/x-ndjson");self.end_headers()
                    def emit(event):
                        self.wfile.write(json.dumps(event).encode()+b"\n");self.wfile.flush()
                    broker.execute(inv,stop,record,emit)
                else:self.reply(404,{"error":"unknown route"})
            except (ValueError,OSError,TypeError,KeyError):
                try:self.reply(403,{"error":"blocked"})
                except OSError:pass
    class Server(ThreadingHTTPServer):
        daemon_threads=False
        block_on_close=True
    server=Server(("127.0.0.1",0),Handler)
    def monitor():
        try:sys.stdin.buffer.read(1)
        finally:
            broker.stop_all()
            server.shutdown()
    threading.Thread(target=monitor,daemon=True).start()
    print(json.dumps({"port":server.server_port}),flush=True)
    try:server.serve_forever(poll_interval=.05)
    finally:server.server_close()

if __name__=="__main__":
    main()
