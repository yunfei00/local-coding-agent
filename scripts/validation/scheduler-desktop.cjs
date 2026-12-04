/* Real Electron + SQLite scheduler. --live seeds only the existing authorized 31B profile. */
const assert = require("node:assert/strict");
const {randomBytes} = require("node:crypto");
const {execFileSync} = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const {_electron} = require("../../desktop/node_modules/playwright-core");
const {launchPortable}=require("./opencode/portable-electron.cjs");

const root = path.resolve(__dirname,"../..");
const reports = path.join(root,"validation-reports");
fs.mkdirSync(reports,{recursive:true});
const data = fs.mkdtempSync(path.join(reports,"scheduler-"));
const project = path.join(data,"验证 工程");
fs.mkdirSync(project);
const live = process.argv.includes("--live");
const v240 = process.argv.includes("--v240");
const localTaskUi = process.argv.includes("--local-task-ui");
const testLogin = process.argv.includes("--login");
const executable = process.argv.find(value=>value.startsWith("--exe="))?.slice(6);
const marker = "SCHED_"+randomBytes(8).toString("hex");
fs.writeFileSync(path.join(project,"receipt.txt"),marker+"\n");
fs.writeFileSync(path.join(project,"outside-scope.txt"),"PRIVATE_FIXTURE");
const env = Object.fromEntries(Object.entries(process.env).filter(([key])=>!key.startsWith("LCA_")&&!key.startsWith("GIT_CONFIG_")&&key!=="ELECTRON_RUN_AS_NODE"));
Object.assign(env,{LCA_DATA_DIR:path.join(data,"agent"),LCA_DESKTOP_DATA_DIR:path.join(data,"desktop"),
  LCA_PROVIDER:"ollama",LCA_OLLAMA_URL:live?"http://127.0.0.1:11435":"http://127.0.0.1:1",
  LCA_OLLAMA_MODEL:live?"gemma4:31b":""});
const python = path.join(root,".venv",process.platform==="win32"?"Scripts/python.exe":"bin/python");
const py = (code,...args) => execFileSync(python,["-X","utf8","-c",code,...args],{cwd:root,env,encoding:"utf8"}).trim();
const report={live,evidence:{},status:"RUNNING"};
let app,page,loginChanged=false;

function seedLiveProfile(){
  const original=path.join(process.env.APPDATA,"local-coding-agent-desktop","local-coding-agent.sqlite3");
  return py(`
import json,sqlite3,sys
from pathlib import Path
from agent.persistence.store import SQLiteStore
with sqlite3.connect(Path(sys.argv[1]).as_uri()+"?mode=ro",uri=True) as db:
    raw=db.execute("select value from settings where key='models.catalog.v1'").fetchone()
    assert raw, "No saved catalog"
catalog=json.loads(raw[0])
allowed={c["connection_id"]:c for c in catalog["connections"] if c["enabled"] and c["provider_type"]=="ollama" and c["base_url"].rstrip("/") in {"http://127.0.0.1:11434","http://127.0.0.1:11435"}}
profile=next((p for p in catalog["profiles"] if p["model_id"]=="gemma4:31b" and p["connection_id"] in allowed),None)
assert profile, "No enabled saved gemma4:31b profile was found"
connection={**allowed[profile["connection_id"]],"base_url":"http://127.0.0.1:11435"}
store=SQLiteStore()
store.set_setting("models.catalog.v1",json.dumps({"connections":[connection],"profiles":[profile]}))
store.close()
print(profile["model_profile_id"])
`,original);
}

async function until(fn,timeout=30000){
  const end=Date.now()+timeout;
  while(Date.now()<end){
    const result=await fn();
    if(result)return result;
    await new Promise(resolve=>setTimeout(resolve,200));
  }
  throw Error("Scheduler verification timed out: "+JSON.stringify(report.evidence));
}

const call=(op,payload={})=>page.evaluate(({op,payload})=>window.localAgent.scheduler(op,payload),{op,payload});
const draft=(overrides={})=>({
  title:"验收提醒",kind:"reminder",body:"只触发本地通知",zone:"Asia/Shanghai",rule:{type:"once",at:Date.now()+6500},
  enabled:true,missed:"coalesce",retries:0,timeout:240,...overrides,
});

function evidenceFromDatabase(){
  return JSON.parse(py(`
import json,sqlite3,sys
from pathlib import Path
with sqlite3.connect(Path(sys.argv[1]).as_uri()+"?mode=ro",uri=True) as db:
    db.row_factory=sqlite3.Row
    print(json.dumps([dict(r) for r in db.execute("select * from scheduled_runs")]))
`,path.join(data,"agent","local-coding-agent.sqlite3")));
}

async function localUi() {
  await page.getByRole("button",{name:"任务中心"}).click();
  const modal=page.getByRole("dialog",{name:"任务中心"});
  await modal.getByText("示例与自然语言草稿").click();
  await modal.getByLabel("描述",{exact:true}).fill("工作日 09:00 提醒我查看记录");
  await modal.getByRole("button",{name:"生成草稿"}).click();
  assert.equal(await modal.getByLabel("标题",{exact:true}).inputValue(),"查看记录");
  assert.equal(await modal.getByLabel("启用",{exact:true}).isChecked(),false);
  await modal.getByRole("button",{name:"预览下次时间"}).click();
  await modal.locator("output").waitFor();
  await modal.getByRole("button",{name:"取消编辑"}).click();
  await modal.getByRole("button",{name:"添加提醒"}).click();
  await modal.getByLabel("标题",{exact:true}).fill("界面增删验收");
  await modal.getByLabel("内容",{exact:true}).fill("本地保存验证");
  await modal.getByRole("button",{name:"保存任务"}).click();
  const row=modal.locator("article").filter({hasText:"界面增删验收"});
  await row.getByRole("button",{name:"编辑",exact:true}).click();
  await modal.getByLabel("标题",{exact:true}).fill("界面更新验收");
  await modal.getByRole("button",{name:"保存任务"}).click();
  const updated=modal.locator("article").filter({hasText:"界面更新验收"});
  await updated.getByRole("button",{name:"停用",exact:true}).click();
  await updated.getByRole("button",{name:"启用",exact:true}).click();
  await until(async()=>Boolean((await call("list")).tasks.find(task=>task.title==="界面更新验收")?.next_run_at));
  await updated.getByRole("button",{name:"停用",exact:true}).click();
  await updated.getByRole("button",{name:"立即运行",exact:true}).click();
  await until(()=>evidenceFromDatabase().find(item=>item.scheduled_at===null && item.state==="succeeded"));
  await updated.getByRole("button",{name:"删除任务",exact:true}).click();
  await until(async()=>!(await call("list")).tasks.some(task=>task.title==="界面更新验收"));
  report.evidence.S02=true;
  await modal.getByRole("button",{name:"Close dialog"}).click();
}

async function validateProgramEditor(){
  const script=path.join(project,"receipt.py"), output=path.join(project,"结果 文件.txt");
  fs.writeFileSync(path.join(project,"pyproject.toml"),"[project]\nname = 'receipt-fixture'\nversion = '0.1.0'\n");
  fs.copyFileSync(path.join(root,"manual-fixtures","v2.4.0-scheduler","receipt.py"),script);
  await app.evaluate(({dialog},filename)=>{
    dialog.showOpenDialog=async()=>({canceled:false,filePaths:[filename]});
    dialog.showMessageBox=async()=>({response:1});
  },script);
  await page.getByRole("button",{name:"任务中心"}).click();
  const modal=page.getByRole("dialog",{name:"任务中心"});
  await modal.getByRole("button",{name:"添加本地任务"}).click();
  await modal.getByRole("button",{name:"浏览脚本"}).click();
  await until(async()=>await modal.getByLabel("标题",{exact:true}).inputValue()==="receipt");
  assert.equal(await modal.getByLabel("程序或脚本").inputValue(),"receipt.py");
  assert.equal(await modal.getByLabel("运行环境",{exact:true}).inputValue(),"python");
  assert.equal(await modal.getByLabel("指定解释器").isVisible(),false);
  await modal.getByText("程序高级设置",{exact:true}).click();
  assert.equal(path.normalize(await modal.getByLabel("工作目录",{exact:true}).inputValue()),path.normalize(project));
  await modal.getByLabel("指定解释器").fill(python);
  await modal.getByLabel("启动参数").fill("结果 文件.txt\n"+marker);
  await modal.getByLabel("结果文件（可选）").fill("结果 文件.txt");
  await modal.getByText("调度高级设置",{exact:true}).click();
  await modal.getByLabel("超时（秒）").fill("3600");
  await modal.getByRole("button",{name:"测试运行",exact:true}).click();
  const trial=modal.getByLabel("测试运行结果");
  await trial.getByText(marker,{exact:false}).first().waitFor({timeout:30000});
  await trial.getByText(/退出码 0/).waitFor();
  assert.equal(fs.readFileSync(output,"utf8").trim(),marker);
  assert.equal((await call("list")).tasks.length,0);
  fs.unlinkSync(output);
  const instant=new Date(Date.now()+90000);
  const local=new Date(instant.getTime()-instant.getTimezoneOffset()*60000).toISOString().slice(0,16);
  await modal.getByLabel("规则",{exact:true}).selectOption("once");
  await modal.getByLabel("开始时间（本地）").fill(local);
  await modal.getByRole("button",{name:"授权并保存"}).click();
  const saved=await until(async()=> (await call("list")).tasks.find(task=>task.title==="receipt"));
  assert(saved.enabled&&saved.authorized&&saved.timeout===3600);
  await call("background",{value:true});
  await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].close());
  await until(async()=>!(await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().length)));
  const final=await until(()=>evidenceFromDatabase().find(run=>run.task_id===saved.id&&run.state==="succeeded"),110000);
  assert.equal(fs.readFileSync(output,"utf8").trim(),marker);
  const details=JSON.parse(final.details);
  assert.equal(details.exit_code,0);
  assert(details.stdout.includes(marker)&&details.stderr.includes("fixture stderr"));
  assert.equal(final.model,null);
  report.evidence.localProgram={trial:true,scheduled:true,timeout:saved.timeout,exit:details.exit_code,model:final.model};
}

async function run() {
  const profileId=live?seedLiveProfile():null;
  app=executable&&/-Portable\.exe$/i.test(executable)?await launchPortable(path.resolve(executable),env):
    await _electron.launch(executable?{executablePath:path.resolve(executable),env,args:[],timeout:60000}:
    {executablePath:require("../../desktop/node_modules/electron"),args:[path.join(root,"desktop")],env,timeout:60000});
  page=await app.firstWindow();
  await until(async()=>{
    const status=await page.evaluate(()=>window.localAgent.getAgentStatus());
    if(status.state==="error")throw Error(status.error);
    return status.state==="ready";
  });
  if(localTaskUi){await validateProgramEditor();await app.close();app=null;return;}
  const before=await page.evaluate(()=>window.localAgent.getProject());
  if(!live&&!v240) await localUi();
  if(testLogin) {
    assert.equal((await call("list")).supportsAutoStart,true);
    assert.equal((await call("list")).autoStart,false);
    loginChanged=true;await call("login",{value:true});
    assert.equal((await call("list")).autoStart,true);
    await call("login",{value:false});loginChanged=false;
    assert.equal((await call("list")).autoStart,false);
    report.evidence.loginToggle=true;
  }
  await call("background",{value:true});
  let options=draft();
  if(live||v240){
    await app.evaluate(({dialog},project)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[project]});},project);
    const opened=await page.evaluate(()=>window.localAgent.openProject());
    assert.equal(opened.canceled,false);
    const listed=await call("list");
    const projectId=listed.projects.find(p=>path.normalize(p.path)===path.normalize(project))?.id;
    assert(projectId);
    await app.evaluate(({dialog})=>{dialog.showMessageBox=async()=>({response:1});});
    if(live){
      assert.equal(listed.profiles.length,1);
      await assert.rejects(()=>call("save",{task:draft({kind:"smart",project_id:projectId,profile_id:profileId,target_file:"../receipt.txt",expected:marker}),authorize:true}));
      options=draft({title:"真实 31B 定时检查",kind:"smart",body:"Read receipt.txt and reply with its sole line.",
        project_id:projectId,profile_id:profileId,target_file:"receipt.txt",expected:marker,timeout:540});
      if(v240){
        fs.mkdirSync(path.join(project,"reports"));
        fs.writeFileSync(path.join(project,"second.txt"),"SECOND_"+marker);
        fs.copyFileSync(path.join(root,"manual-fixtures","v2.4.0-scheduler","receipt.py"),path.join(project,"receipt.py"));
        await page.getByLabel("Chat model",{exact:true}).selectOption("profile:"+profileId);
        await page.locator(".composer textarea").fill("每隔半小时重复运行这个脚本");
        await page.locator(".send-button").click();
        await page.getByRole("button",{name:"编辑并确认任务"}).waitFor({timeout:260000});
        const action=page.getByRole("button",{name:"编辑并确认任务"});
        report.evidence.draft_requests=Number(await action.locator("xpath=..").getAttribute("data-model-requests"));
        assert(report.evidence.draft_requests>0);
        await action.click();
        const modal=page.getByRole("dialog",{name:"任务中心"});
        assert.equal(await modal.locator('select:has(option[value="program"]):has(option[value="smart"]):not(:has(option[value="all"]))').inputValue(),"program");
        assert.equal(await modal.getByLabel("间隔（分钟）").inputValue(),"30");
        await modal.getByLabel("程序或脚本").fill("receipt.py");
        await modal.getByText("程序高级设置",{exact:true}).click();
        await modal.getByLabel("指定解释器").fill(python);
        await modal.getByRole("button",{name:"授权并保存"}).click();
        await until(async()=> (await call("list")).tasks.find(task=>task.kind==="program"&&task.enabled&&task.authorized&&task.source_thread_id));
        await modal.getByRole("button",{name:"Close dialog"}).click();
        report.evidence.T11=true;
        options=draft({...options,title:"真实 31B 多文件报告",body:"Read both approved files, then put both contents in the final report. Do not use tools besides read.",
          expected:"",target_file:"",rule:{type:"once",at:Date.now()+6500},options:{read_paths:["receipt.txt","second.txt"],report_dir:"reports"}});
      }
    }else{
      fs.copyFileSync(path.join(root,"manual-fixtures","v2.4.0-scheduler","receipt.py"),path.join(project,"receipt.py"));
      const threadInfo=await page.evaluate(()=>window.localAgent.getProject());
      const thread=threadInfo.payload.active_thread||(await page.evaluate(()=>window.localAgent.createThread(undefined,"Program draft"))).payload.thread;
      await assert.rejects(()=>call("script_draft",{file:"missing.py",project_id:projectId}));
      const {task:script}=await call("script_draft",{file:"receipt.py",project_id:projectId,source_thread_id:thread.id});
      assert.equal(script.options.program,"receipt.py");
      options=draft({...script,timeout:15,options:{...script.options,executable:python,args:["结果 文件.txt",marker],
        output_file:"结果 文件.txt",output_marker:marker}});
      report.evidence.T12=true;
    }
  }
  const scheduled=(await call("save",{task:options,authorize:live||v240})).task;
  assert.equal(scheduled.enabled,1);
  assert.equal(scheduled.next_run_at,options.rule.at);
  if(v240&&!live){
    await page.evaluate(({thread,project})=>window.localAgent.deleteThread(thread,project),
      {thread:scheduled.source_thread_id,project:options.project_id});
    assert((await call("list")).tasks.some(task=>task.id===scheduled.id));
    report.evidence.T13=true;
  }
  await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].close());
  await until(async()=>!(await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().length)));
  const state=await until(()=>evidenceFromDatabase().find(item=>item.scheduled_at===options.rule.at &&
    !["queued","running","retry_wait"].includes(item.state)),live?570000:40000);
  report.evidence.scheduled=state;
  assert.equal(state.state,"succeeded",state.code);
  assert.equal(state.attempt,1);
  if(v240&&live){
    const output=path.join(project,"reports",`scheduled-${state.id}.md`);
    const contents=fs.readFileSync(output,"utf8");
    assert(contents.includes(marker)&&contents.includes("SECOND_"+marker));
    assert.equal(fs.readFileSync(path.join(project,"outside-scope.txt"),"utf8"),"PRIVATE_FIXTURE");
    assert.equal(state.model,"gemma4:31b");
    assert(JSON.parse(state.details).model_requests>=1);
    report.evidence.T14=report.evidence.T15=true;
  }else if(v240){
    const details=JSON.parse(state.details);
    assert.equal(state.model,null);
    assert.equal(details.exit_code,0);
    assert(details.stdout.includes(marker)&&details.stderr.includes("fixture stderr"));
    assert.equal(fs.readFileSync(path.join(project,"结果 文件.txt"),"utf8").trim(),marker);
    report.evidence.T01=report.evidence.T04=report.evidence.T05=report.evidence.T09=true;
  }else if(live){
    assert.equal(state.model,"gemma4:31b");
    assert(state.result.includes(marker));
    assert.equal(fs.readFileSync(path.join(project,"receipt.txt"),"utf8"),marker+"\n");
    assert.equal(fs.readFileSync(path.join(project,"outside-scope.txt"),"utf8"),"PRIVATE_FIXTURE");
    assert.equal(py("import sqlite3,sys; db=sqlite3.connect(sys.argv[1]); print(db.execute('select count(*) from messages').fetchone()[0])",
      path.join(data,"agent","local-coding-agent.sqlite3")),"0");
    assert(!fs.existsSync(path.join(data,"desktop","opencode-session-bindings.json")));
    assert(!fs.existsSync(path.join(data,"desktop","opencode-projects")));
    report.evidence.S07=true;
  } else {
    assert.equal(state.model,null);
    assert.equal(state.result,"系统已显示本地通知");
    assert.equal(before.payload?.messages?.length,0);
    report.evidence.S05=true;
  }
  await app.close();
  app=null;
}

run().then(()=>{report.status="PASS";},error=>{report.status="FAIL";report.error=String(error.stack||error);process.exitCode=1;})
  .finally(async()=>{
    if(loginChanged && page) await call("login",{value:false}).catch(()=>{});
    if(app)await app.close().catch(()=>{});
    fs.writeFileSync(path.join(data,"report.json"),JSON.stringify(report,null,2));
    console.log(JSON.stringify({...report,dir:data}));
  });
