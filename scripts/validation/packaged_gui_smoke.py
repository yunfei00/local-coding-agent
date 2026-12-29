"""真实冻结 worker 的窗口发现、UIA 输入/点击及保存验证；不使用模型或用户工程。"""
import argparse
import json
import os
from pathlib import Path
import subprocess
import tempfile
import sys
import threading
import queue
import uuid


def check_computer_panel(command, pid, expected=None):
    # The actual frozen panel worker must select only our disposable fixture.
    with subprocess.Popen(
        command,
        stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
        encoding="utf-8", env={**os.environ, "PYTHONUTF8": "1", "PYTHONUNBUFFERED": "1"},
        creationflags=subprocess.CREATE_NO_WINDOW,
    ) as worker:
        events = queue.Queue()

        def read_events():
            for line in worker.stdout:
                if line.startswith("@panel:"):
                    events.put(line[7:])
            events.put(None)

        reader = threading.Thread(target=read_events, daemon=True)
        reader.start()

        def send(message):
            worker.stdin.write(json.dumps(message, ensure_ascii=False) + "\n")
            worker.stdin.flush()

        def receive():
            line = events.get(timeout=20)
            if line is None:
                worker.wait(timeout=5)
                message = worker.stderr.read().strip()[-400:]
                raise RuntimeError(f"Frozen Computer Use worker exited before its next panel event: {message}")
            return json.loads(line)

        try:
            send({"task": "验收隔离 WinForms 窗口", "model": "unused", "url": "http://127.0.0.1:1"})
            selection = receive()
            targets = [item for item in selection.get("windows", []) if item["pid"] == pid]
            if selection["event"] != "select" or len(targets) != 1:
                raise RuntimeError("Frozen Computer Use did not enumerate the owned test window")
            if expected is None:
                worker.stdin.close()
                if worker.wait(timeout=8) == 0:
                    raise RuntimeError("Frozen Computer Use treated a disconnected session as success")
                return
            send({"token": selection["token"], "ids": [targets[0]["id"]], "mode": "watch",
                  "steps": 1, "seconds": 8, "text": True, "expected": expected})
            result = receive()
            audit = result.get("audit", {})
            if (result["event"] != "report" or audit.get("outcome") != "matched" or
                    audit.get("verification") != "UIA" or audit.get("actions") != [] or
                    audit.get("model_requests") != 0 or worker.wait(timeout=8) != 0):
                raise RuntimeError("Frozen Computer Use did not independently verify the fixture via UIA")
        finally:
            if worker.poll() is None:
                worker.kill()
                worker.wait(timeout=8)
            reader.join(timeout=5)


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('executable',type=Path)
    parser.add_argument('--output',type=Path,required=True)
    args=parser.parse_args()
    repo=Path(__file__).resolve().parents[2]
    compiler=Path(os.environ['WINDIR'])/'Microsoft.NET/Framework64/v4.0.30319/csc.exe'
    report={'result':'RUNNING','model':'NOT_USED','worker':'frozen executable','operations':[]}
    fixture=None;temporary=None
    try:
        sys.path.insert(0,str(repo))
        from agent.desktop.session import require_interactive_session
        from agent.desktop.resources import require_resources
        require_resources();require_interactive_session()
        temporary=tempfile.TemporaryDirectory(prefix='lca-packaged-uia-')
        directory=temporary.name
        folder=Path(directory);program=folder/'GuiFixture.exe'
        built=subprocess.run([str(compiler),'/nologo','/target:exe','/out:'+str(program),'/reference:System.Windows.Forms.dll','/reference:System.Drawing.dll',str(repo/'manual-fixtures/v10-release-app/Main.cs')],capture_output=True,timeout=30)
        if built.returncode:raise RuntimeError('Native acceptance fixture compilation failed')
        fixture=subprocess.Popen([str(program),str(folder)],stdout=subprocess.PIPE,stderr=subprocess.PIPE,creationflags=subprocess.CREATE_NO_WINDOW)
        ready_lines=queue.Queue()
        threading.Thread(target=lambda:ready_lines.put(fixture.stdout.readline()),daemon=True).start()
        try:ready=ready_lines.get(timeout=30).decode('utf-8',errors='replace').strip()
        except queue.Empty:raise RuntimeError('Native fixture readiness exceeded 30 seconds')
        if ready!='LCA_GUI_READY pid='+str(fixture.pid):raise RuntimeError('Native fixture readiness not proven')
        def call(operation,arguments,binding=None):
            request={'operation':operation,'arguments':arguments}
            if binding:request['binding']=binding
            result=subprocess.run([str(args.executable.resolve()),'--desktop-worker'],input=json.dumps(request,ensure_ascii=False).encode('utf-8'),capture_output=True,timeout=45,creationflags=subprocess.CREATE_NO_WINDOW)
            if result.returncode:raise RuntimeError('Frozen worker exit='+str(result.returncode))
            response=json.loads(result.stdout)
            report['operations'].append({'operation':operation,'ok':response.get('ok'),'code':response.get('code')})
            if not response.get('ok'):raise RuntimeError(str(response.get('code'))+': '+str(response.get('message')))
            return response['data']
        windows=call('desktop_list_windows',{'pid':fixture.pid})['windows']
        if len(windows)!=1:raise RuntimeError('Frozen worker did not identify exactly one owned native window')
        binding=windows[0]['identity'];value='PACKAGED-'+uuid.uuid4().hex[:10]
        call('desktop_focus_window',{},binding)
        call('desktop_type_text',{'selector':{'automation_id':'DisplayName'},'text':value,'confirm_risk':True},binding)
        call('desktop_click',{'selector':{'automation_id':'Save'},'confirm_risk':True},binding)
        inspected=call('desktop_inspect',{},binding)
        if (folder/'gui-saved.txt').read_text(encoding='utf-8')!=value:raise RuntimeError('Native Save did not persist actual input')
        if not any(c.get('name')=='已保存：'+value for c in inspected['controls']):raise RuntimeError('Saved UIA status did not reflect the actual saved value')
        panel = [str(args.executable.resolve()), '--computer-use-panel']
        check_computer_panel(panel, fixture.pid, '已保存：'+value)
        check_computer_panel(panel, fixture.pid)
        fixture.terminate();fixture.wait(timeout=10);fixture=None
        report.update(result='PASS',owned_window=True,saved_file=True,saved_uia_status=True,fixture_exited=True,
                      computer_use_uia=True,computer_use_disconnected=True)
    except Exception as exc:
        code=getattr(exc,'code','')
        blocked=code in {'DESKTOP_SESSION_LOCKED','DESKTOP_SESSION_UNAVAILABLE','DESKTOP_SECURE_DESKTOP','BLOCKED_RESOURCE'}
        report.update(result='BLOCKED' if blocked else 'FAIL',error_code=code,error=str(exc)[:700])
    finally:
        if fixture:
            fixture.terminate();fixture.wait(timeout=10)
        if temporary:temporary.cleanup()
        args.output.parent.mkdir(parents=True,exist_ok=True)
        args.output.write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding='utf-8')
    print(json.dumps(report,ensure_ascii=False))
    return 0 if report['result']=='PASS' else 1


if __name__=='__main__':raise SystemExit(main())
