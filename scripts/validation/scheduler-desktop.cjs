/* Real Electron + SQLite scheduler. --live seeds only the existing authorized 31B profile. */
const assert = require("node:assert/strict");
const {randomBytes} = require("node:crypto");
const {execFileSync} = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const {_electron} = require("../../desktop/node_modules/playwright-core");

const root = path.resolve(__dirname,"../..");
const reports = path.join(root,"validation-reports");
fs.mkdirSync(reports,{recursive:true});
const data = fs.mkdtempSync(path.join(reports,"scheduler-"));
const project = path.join(data,"验证 工程");
fs.mkdirSync(project);
const live = process.argv.includes("--live");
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
    print(json.dumps([dict(r) for r in db.execute("select id,state,scheduled_at,attempt,result,code,model from scheduled_runs")]))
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
  await modal.getByRole("button",{name:"新建任务"}).click();
  await modal.getByLabel("标题",{exact:true}).fill("界面增删验收");
  await modal.getByLabel("内容",{exact:true}).fill("本地保存验证");
  await modal.getByRole("button",{name:"保存任务"}).click();
  const row=modal.locator("article").filter({hasText:"界面增删验收"});
  await row.getByRole("button",{name:"编辑",exact:true}).click();
  await modal.getByLabel("标题",{exact:true}).fill("界面更新验收");
  await modal.getByRole("button",{name:"保存任务"}).click();
  const updated=modal.locator("article").filter({hasText:"界面更新验收"});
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

async function run() {
  const profileId=live?seedLiveProfile():null;
  app=await _electron.launch(executable?{executablePath:path.resolve(executable),env,args:[],timeout:60000}:
    {executablePath:require("../../desktop/node_modules/electron"),args:[path.join(root,"desktop")],env,timeout:60000});
  page=await app.firstWindow();
  await until(async()=>{
    const status=await page.evaluate(()=>window.localAgent.getAgentStatus());
    if(status.state==="error")throw Error(status.error);
    return status.state==="ready";
  });
  const before=await page.evaluate(()=>window.localAgent.getProject());
  if(!live) await localUi();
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
  if(live){
    await app.evaluate(({dialog},project)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[project]});},project);
    const opened=await page.evaluate(()=>window.localAgent.openProject());
    assert.equal(opened.canceled,false);
    const listed=await call("list");
    assert.equal(listed.profiles.length,1);
    const projectId=listed.projects.find(p=>path.normalize(p.path)===path.normalize(project))?.id;
    assert(projectId);
    await assert.rejects(()=>call("save",{task:draft({kind:"smart",project_id:projectId,profile_id:profileId,target_file:"../receipt.txt",expected:marker}),authorize:true}));
    await app.evaluate(({dialog})=>{dialog.showMessageBox=async()=>({response:1});});
    options=draft({title:"真实 31B 定时检查",kind:"smart",body:"Read receipt.txt and reply with its sole line.",
      project_id:projectId,profile_id:profileId,target_file:"receipt.txt",expected:marker,timeout:540});
  }
  const scheduled=(await call("save",{task:options,authorize:live})).task;
  assert.equal(scheduled.enabled,1);
  assert.equal(scheduled.next_run_at,options.rule.at);
  await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].close());
  await until(async()=>!(await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().length)));
  const state=await until(()=>evidenceFromDatabase().find(item=>item.scheduled_at===options.rule.at &&
    !["queued","running","retry_wait"].includes(item.state)),live?570000:40000);
  report.evidence.scheduled=state;
  assert.equal(state.state,"succeeded",state.code);
  assert.equal(state.attempt,1);
  if(live){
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
