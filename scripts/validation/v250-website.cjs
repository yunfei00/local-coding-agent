/* Real Settings, Chromium, credentials and loopback HTTP. No model calls. */
const assert=require("node:assert/strict");
const {createHash}=require("node:crypto");
const {createServer}=require("node:http");
const {execFileSync}=require("node:child_process");
const {setTimeout:wait}=require("node:timers/promises");
const fs=require("node:fs");
const path=require("node:path");
const {_electron}=require("../../desktop/node_modules/playwright-core");
const {startSite}=require("../../manual-fixtures/v2.5.0-automation/site.cjs");
const {closeOwnedApplication}=require("./live_gui_guard.cjs");
const {launchPortable}=require("./opencode/portable-electron.cjs");
const root=path.resolve(__dirname,"../..");
const directory=path.join(root,"validation-reports");
fs.mkdirSync(directory,{recursive:true});
const data=fs.mkdtempSync(path.join(directory,"v250-website-"));
const live=process.argv.includes("--live");
const liveFallback=process.argv.includes("--live-fallback");
assert(!liveFallback||live,"--live-fallback requires --live");
const tray=process.argv.includes("--tray");
assert(!tray||liveFallback,"--tray requires the bounded live fallback scenario");
const skillOnly=process.argv.includes("--skill-live");
const skillMock=process.argv.includes("--skill-mock");
const nativeParameters=process.argv.includes("--native-parameters");
assert(!nativeParameters||skillMock,"Native parameters regression requires the isolated mock model");
const parameters=process.argv.includes("--parameters");
const steps=process.argv.includes("--steps");
const slowLogin=process.argv.includes("--slow-login");
const unbounded=process.argv.includes("--unbounded");
assert(!unbounded||live&&liveFallback&&steps,"--unbounded is for the single live mixed-workflow validation");
const sessionReuse=process.argv.includes("--session-reuse");
const executable=process.argv.find(arg=>arg.startsWith("--exe="))?.slice(6);
const report={status:"FAIL",live:live||skillOnly,modelRequests:0,checks:[]};
let app,site,provider;

async function launch(env){
  app=executable?await launchPortable(executable,env,["--disable-gpu"]):
    await _electron.launch({executablePath:require("../../desktop/node_modules/electron"),args:[path.join(root,"desktop"),"--disable-gpu"],env});
  const page=await app.firstWindow();
  page.setDefaultTimeout(20000);
  return page;
}

async function closeApp(){
  if(!app)return;
  const instance=app;
  app=null;
  if(executable)await instance.close();
  else assert(!(await closeOwnedApplication(instance,instance.process())).forced);
}

function seedLiveProfile(env){
  const python=path.join(root,".venv","Scripts","python.exe");
  const existing=path.join(process.env.APPDATA,"local-coding-agent-desktop","local-coding-agent.sqlite3");
  return execFileSync(python,["-c",`
from contextlib import closing
from pathlib import Path
import json, sqlite3, sys
from agent.persistence.store import SQLiteStore
with closing(sqlite3.connect(Path(sys.argv[1]).as_uri()+"?mode=ro",uri=True)) as source:
    row=source.execute("select value from settings where key='models.catalog.v1'").fetchone()
    assert row, "No saved model catalog"
catalog=json.loads(row[0])
allowed={item["connection_id"]:item for item in catalog["connections"] if item["enabled"] and item["provider_type"]=="ollama" and item["base_url"].rstrip("/") in ("http://127.0.0.1:11434","http://127.0.0.1:11435")}
profile=next((item for item in catalog["profiles"] if item["model_id"]=="gemma4:31b" and item["connection_id"] in allowed),None)
assert profile, "No saved gemma4:31b profile for the authorized forward"
connection={**allowed[profile["connection_id"]], "base_url":"http://127.0.0.1:11435"}
with closing(SQLiteStore()) as store:
    store.set_setting("models.catalog.v1",json.dumps({"connections":[connection],"profiles":[profile]}))
print(profile["model_profile_id"])
`,existing],{env,cwd:root,encoding:"utf8"}).trim();
}

function scheduledTerminal(env,taskId){
  const python=path.join(root,".venv","Scripts","python.exe");
  const database=path.join(env.LCA_DATA_DIR,"local-coding-agent.sqlite3");
  return JSON.parse(execFileSync(python,["-c",`
from contextlib import closing
from pathlib import Path
import json, sqlite3, sys
with closing(sqlite3.connect(Path(sys.argv[1]).as_uri()+"?mode=ro",uri=True)) as db:
    db.row_factory=sqlite3.Row
    row=db.execute("""SELECT id,state,result,details,scheduled_at FROM scheduled_runs
        WHERE task_id=? AND scheduled_at IS NOT NULL AND finished_at IS NOT NULL ORDER BY started_at DESC LIMIT 1""", (sys.argv[2],)).fetchone()
    result=dict(row) if row else None
    if result and result["details"]:
        result["details"]=json.loads(result["details"])
    print(json.dumps(result))
`,database,taskId],{env,cwd:root,encoding:"utf8"}));
}

async function verifyWorkflow(page,credential,liveProfile,env){
  const project=path.join(data,"fixture project");
  const output=path.join(project,"reports");
  fs.mkdirSync(output,{recursive:true});
  const fixtureFile=path.join(project,"reference.txt");
  if(parameters)fs.writeFileSync(fixtureFile,"isolated file parameter");
  const seen=[];
  const primary="workflow-primary-profile",fallback="workflow-fallback-profile",connection="workflow-test-connection";
  const primaryModel="synthetic-workflow-primary",fallbackModel="synthetic-workflow-fallback";
  if(!live||liveFallback)provider=createServer(async(req,res)=>{
    if(req.method!=="POST"||req.url!=="/v1/chat/completions"){res.writeHead(404).end();return;}
    const chunks=[];
    for await(const chunk of req)chunks.push(chunk);
    const body=Buffer.concat(chunks).toString("utf8"),value=JSON.parse(body);
    seen.push({model:value.model,containsArtifact:body.includes(site.marker),
      hasCredentials:body.includes(site.password)||body.includes(site.username),tools:value.tools?.length??0});
    if(value.model===primaryModel||seen.filter(item=>item.model===fallbackModel).length===1){
      res.writeHead(400,{"Content-Type":"application/json"}).end('{"error":{"message":"controlled fixture rejection"}}');return;
    }
    const event=(delta,finish_reason)=>"data: "+JSON.stringify({id:"workflow-fixture",object:"chat.completion.chunk",
      created:1,model:value.model,choices:[{index:0,delta,finish_reason}]})+"\n\n";
    res.writeHead(200,{"Content-Type":"text/event-stream"}).end(event({role:"assistant",content:"核验标记 "+site.marker},null)+
      event({},"stop")+"data: [DONE]\n\n");
  });
  if(provider)await new Promise(resolve=>provider.listen(0,"127.0.0.1",resolve));
  await app.evaluate(({dialog},file)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[file]});},project);
  assert.equal((await page.evaluate(()=>window.localAgent.openProject())).canceled,false);
  const scheduler=(op,payload={})=>page.evaluate(({op,payload})=>window.localAgent.scheduler(op,payload),{op,payload});
  const modelCatalog=(op,payload={})=>page.evaluate(({op,payload})=>window.localAgent.taskRequest("",op,payload),{op,payload});
  const projectId=(await scheduler("list")).projects.find(item=>path.normalize(item.path)===path.normalize(project))?.id;
  assert(projectId);
  const stepHits=path.join(project,"program-calls.txt");
  const mcpHits=path.join(project,"mcp-calls.jsonl");
  let program,inspection;
  if(steps){
    fs.writeFileSync(path.join(project,"convert.py"),[
      "from pathlib import Path","import hashlib, os",
      "source = Path(os.environ['LCA_WORKFLOW_ARTIFACT']).read_bytes()",
      "assert hashlib.sha256(source).hexdigest() == os.environ['LCA_WORKFLOW_SHA256']",
      "with Path('program-calls.txt').open('a', encoding='utf8') as f:",
      "    f.write('verified\\n')",
      "print('PROGRAM_VERIFIED ' + source.decode())",
    ].join("\n"));
    program=(await scheduler("save",{authorize:true,task:{kind:"program",title:"工作流校验脚本",body:"核对下载内容",
      project_id:projectId,enabled:true,zone:"UTC",rule:{type:"once",at:Date.now()+86400000},timeout:40,retries:0,missed:"skip",
      options:{runtime:"python",program:"convert.py",cwd:".",executable:path.join(root,".venv","Scripts","python.exe")}}})).task;
    assert(program.authorized);
    await page.evaluate(server=>window.localAgent.upsertMcpServer(server),{
      name:"Workflow test fixture",transport:"stdio",enabled:true,trusted:true,command:process.execPath,
      args:[path.join(root,"scripts","validation","opencode","mcp-fixture-server.cjs")],scope:"project",project_id:projectId,
      env:{LCA_MCP_CALL_LOG:mcpHits},
    });
    inspection=(await scheduler("workflow_choices",{project_id:projectId})).servers.find(server=>server.name==="Workflow test fixture");
    assert(inspection);
  }
  const base=(await modelCatalog("task.catalog.get")).payload.catalog;
  const profiles=live?(liveFallback?[primary,liveProfile]:[liveProfile]):[primary,fallback];
  if(live)assert.deepEqual(base.profiles.map(item=>item.model_id),["gemma4:31b"]);
  if(provider)await modelCatalog("task.catalog.update",{catalog:{connections:[...base.connections,{
    connection_id:connection,display_name:"Workflow model fixture",provider_type:"ollama",enabled:true,
    base_url:"http://127.0.0.1:"+provider.address().port,credential_reference:null,
  }],profiles:[...base.profiles,...(liveFallback?[primaryModel]:[primaryModel,fallbackModel]).map((model_id,index)=>({
    model_profile_id:profiles[index],connection_id:connection,model_id,
    display_name:model_id,max_output_tokens:256,
  }))]}});
  const skill="fixture-release-review";
  const schema=parameters?{schema_version:1,fields:[
    {id:"link",label:"下载元素参数",type:"enum",required:true,choices:["download","missing"],default:"download"},
    {id:"reference",label:"工程参考文件",type:"file",required:true},
    {id:"account",label:"额外授权引用",type:"credential",required:true},
  ]}:undefined;
  const inputs=parameters?{link:"download",reference:"reference.txt",account:credential.id}:undefined;
  await page.evaluate(async({skill,origin,schema})=>{
    await window.localAgent.editSkill({name:skill,manifest:"---\nname: "+skill+"\ndescription: Fixture release review\n---\n\nRead release data.",edit:false,
      workflow:{schema_version:1,origin,login:{page:"/login",username:"#user",password:"#pass",submit:"#sign-in",success:"#ready"},
        version:"#version",checksum:"#sha",download:schema?"#{{link}}":"#download",...(schema?{parameters:schema}:{})}},"project");
    await window.localAgent.enableSkill(skill,true,"project");
  },{skill,origin:site.origin,schema});
  assert((await scheduler("workflow_choices",{project_id:projectId})).skills.some(item=>item.name===skill&&item.scope==="project"));
  const draft={kind:"smart",title:"测试网站报告",body:"Analyze approved data",project_id:projectId,
    zone:"UTC",rule:{type:"once",at:Date.now()+(tray?90000:86400000)},enabled:true,timeout:unbounded?0:live?420:85,retries:0,missed:"skip",options:{report_dir:"reports",
      workflow:{skill,scope:"project",credential_id:credential.id,parameters:inputs,policy:{mode:live&&!liveFallback?"fixed":"priority",profiles,requests:live?(liveFallback?3:2):4,tokens:50000,seconds:live?360:60,
        allowOnline:false,allowCharges:false}}}};
  await page.getByRole("button",{name:"关闭",exact:true}).click();
  await page.getByRole("button",{name:"任务中心",exact:true}).click();
  const center=page.getByRole("dialog",{name:"任务中心"});
  await center.getByRole("button",{name:"添加 Skill 任务",exact:true}).click();
  await center.getByLabel("标题",{exact:true}).fill(draft.title);
  await center.getByLabel("工作流工程",{exact:true}).selectOption(projectId);
  await center.getByLabel("工作流技能",{exact:true}).selectOption("project:"+skill);
  await center.getByLabel("工作流凭据",{exact:true}).selectOption(credential.id);
  if(parameters){
    assert.equal(await center.getByLabel("下载元素参数",{exact:true}).inputValue(),"download");
    await app.evaluate(({dialog},file)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[file]});},fixtureFile);
    await center.getByRole("group",{name:"Skill 参数"}).getByRole("button",{name:"浏览",exact:true}).click();
    await page.waitForFunction(()=>document.querySelector('input[aria-label="工程参考文件"]')?.value==="reference.txt");
    await center.getByLabel("额外授权引用",{exact:true}).selectOption(credential.id);
  }
  if(steps){
    await center.getByText("模型分析前的程序与只读 MCP 步骤",{exact:true}).click();
    await center.getByRole("button",{name:"添加本地程序步骤"}).click();
    await center.getByLabel("已授权程序",{exact:true}).selectOption(program.id);
    await center.getByRole("button",{name:"添加只读 MCP 步骤"}).click();
    await center.getByLabel("可信 MCP 服务",{exact:true}).selectOption(inspection.id);
    await center.getByLabel("只读工具名称",{exact:true}).fill("echo");
    await center.getByLabel("JSON 参数",{exact:true}).fill(JSON.stringify({text:"MCP_VERIFIED "+site.marker}));
  }
  await center.getByLabel("报告目录（工程相对路径）",{exact:true}).fill(draft.options.report_dir);
  await center.getByLabel("模型策略",{exact:true}).selectOption(draft.options.workflow.policy.mode);
  const available=(await scheduler("list")).automationProfiles;
  for(const id of profiles){
    const label=available.find(item=>item.id===id)?.label;
    assert(label);
    await center.getByRole("checkbox",{name:label+" · 本地",exact:true}).check();
  }
  await center.getByText("模型预算与在线授权",{exact:true}).click();
  await center.getByLabel("模型请求预算",{exact:true}).fill(String(draft.options.workflow.policy.requests));
  await center.getByLabel("保守 Token 预算",{exact:true}).fill(String(draft.options.workflow.policy.tokens));
  await center.getByLabel("单模型超时（秒）",{exact:true}).fill(String(draft.options.workflow.policy.seconds));
  await center.getByLabel("规则",{exact:true}).selectOption("once");
  const tomorrow=new Date(draft.rule.at);
  const local=new Date(tomorrow.getTime()-tomorrow.getTimezoneOffset()*60000).toISOString().slice(0,16);
  await center.getByLabel("开始时间（本地）",{exact:true}).fill(local);
  await center.getByText("调度高级设置",{exact:true}).click();
  if(!unbounded){
    await center.getByRole("checkbox",{name:"不限运行时间，授权后可手动取消"}).uncheck();
    await center.getByLabel("超时（秒）",{exact:true}).fill(String(draft.timeout));
  }
  await center.getByRole("button",{name:"授权并保存",exact:true}).click();
  await center.getByText(draft.title,{exact:true}).waitFor();
  const task=(await scheduler("list")).tasks.find(item=>item.title===draft.title);
  assert(task?.authorized);
  assert.equal(task.timeout,draft.timeout);
  assert.deepEqual(task.options.workflow.policy.profiles,profiles);
  if(parameters)assert.deepEqual(task.options.workflow.parameters,inputs);
  report.checks.push("workflow_task_saved_via_desktop_form");
  async function terminal(id){
    for(let attempt=0;attempt<(unbounded?1800:live?870:200);attempt++){
      const run=(await scheduler("list")).runs.find(item=>item.id===id);
      if(run&&!['queued','running','retry_wait'].includes(run.state))return run;
      await wait(500);
    }
    throw new Error("工作流验收超时");
  }
  async function runNow(){return terminal((await scheduler("run",{id:task.id})).run_id);}
  if(!live){
    const failure=await runNow();
    assert.equal(failure.state,"failed",JSON.stringify(failure));
    assert.equal(failure.code,"ANALYSIS_FAILED");
    await closeApp();
    page=await launch(env);
    for(let attempt=0;;attempt++){
      try{await scheduler("list");break;}
      catch(error){if(attempt>=100)throw error;await wait(200);}
    }
    if(parameters){
      assert.deepEqual((await scheduler("list")).tasks.find(value=>value.id===task.id).options.workflow.parameters,inputs);
      report.checks.push("typed_parameters_picker_and_restart");
    }
  }
  let success;
  if(tray){
    assert(task.next_run_at>Date.now()+1000);
    await scheduler("background",{value:true});
    await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().find(window=>window.isVisible())?.close());
    for(let attempt=0;await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().length);attempt++){
      if(attempt>=40)throw new Error("主窗口未按托盘策略关闭");
      await wait(100);
    }
    const deadline=task.next_run_at+440000;
    while(!success&&Date.now()<deadline){success=scheduledTerminal(env,task.id);if(!success)await wait(1500);}
    assert(success,"后台调度没有产生终态记录");
    assert.equal(success.scheduled_at,task.next_run_at);
    report.checks.push("tray_fired_after_window_closed");
    await closeApp();
    page=await launch(env);
    for(let attempt=0;;attempt++){
      try{await scheduler("list");break;}
      catch(error){if(attempt>=100)throw error;await wait(200);}
    }
  }else if(live)success=await runNow();
  if(success){
    const total=success.details?.model_requests;
    report.modelRequests=Number.isSafeInteger(total)&&total>=seen.length?total-seen.length:null;
    report.mockModelRequests=seen.length;
    report.model="gemma4:31b";
    assert.equal(success.state,"succeeded",JSON.stringify(success));
    assert(report.modelRequests>=1&&report.modelRequests<=2);
    if(liveFallback){
      assert.deepEqual(seen,[{model:primaryModel,containsArtifact:true,hasCredentials:false,tools:0}]);
      assert.deepEqual(success.details.attempts.map(item=>[item.id,item.status]),[[primary,"failed"],[liveProfile,"succeeded"]]);
      report.mockModelRequests=seen.length;
      report.checks.push("priority_fallback_to_real_gemma");
    }
  }
  assert.equal(site.hits.download,1);
  const artifact=fs.readFileSync(path.join(output,"artifact-"+site.sha256+".txt"));
  assert.equal(createHash("sha256").update(artifact).digest("hex"),site.sha256);
  if(!live)assert.equal((await runNow()).state,"succeeded");
  const reportPath=path.join(output,"report-"+site.sha256+".md");
  assert(fs.readFileSync(reportPath,"utf8").includes(site.marker));
  assert.equal(site.hits.download,1);
  assert.match((await runNow()).result,/无新增文件/);
  assert.equal(site.hits.download,1);
  if(steps){
    const result=fs.readFileSync(reportPath,"utf8");
    const calls=fs.readFileSync(mcpHits,"utf8").trim().split("\n").map(line=>JSON.parse(line));
    assert.equal(fs.readFileSync(stepHits,"utf8").replaceAll("\r\n","\n"),"verified\n");
    assert.deepEqual(calls.map(item=>[item.tool,item.args?.text]),[
      ["__tools_list__",undefined],["echo","MCP_VERIFIED "+site.marker],
    ]);
    assert(result.split("## 已核对的前序工具执行")[0].includes(site.marker),"The model report must independently cite the verified marker");
    assert(result.includes("PROGRAM_VERIFIED "+artifact.toString().trim()));
    assert(result.includes("MCP_VERIFIED "+site.marker));
    report.checks.push("real_program_verified_input","actual_readonly_mcp_call","no_replay_after_model_retry");
    return;
  }
  if(!live){
    assert.deepEqual(seen,[primaryModel,fallbackModel,primaryModel,fallbackModel].map(model=>({model,containsArtifact:true,hasCredentials:false,tools:0})));
    report.mockModelRequests=seen.length;
    report.checks.push("priority_fallback","analysis_resumes_without_download_after_restart");
    const originalTasks=(await scheduler("list")).tasks;
    await app.evaluate(({dialog})=>{dialog.showMessageBox=async()=>({response:1});});
    const {run_id}=await scheduler("test_workflow",{task:{...draft,enabled:false,options:{...draft.options,
      workflow:{...draft.options.workflow,policy:{...draft.options.workflow.policy,mode:"fixed",profiles:[fallback],requests:1}},
    }}});
    const trial=await terminal(run_id);
    assert.equal(trial.state,"succeeded",JSON.stringify(trial));
    assert.match(path.relative(output,trial.details.output_file),/^trial-[a-z0-9]+[\\/]report-/i);
    assert(fs.readFileSync(trial.details.output_file,"utf8").includes(site.marker));
    assert.deepEqual((await scheduler("list")).tasks,originalTasks);
    assert.equal(site.hits.download,2);
    report.trial={mockModelRequests:seen.length-report.mockModelRequests,downloads:1};
    report.checks.push("one_shot_trial_uses_own_output_and_leaves_schedule_unchanged");
    const analysisStart=seen.length;
    for(const mode of ["available","all"]){
      const folder=path.join(output,mode);
      fs.mkdirSync(folder);
      const filename="artifact-"+site.sha256+".txt";
      fs.linkSync(path.join(output,filename),path.join(folder,filename));
      const saved=await scheduler("save",{task:{...draft,title:"策略验收 "+mode,options:{...draft.options,report_dir:"reports/"+mode,
        workflow:{...draft.options.workflow,policy:{...draft.options.workflow.policy,mode,requests:2}},
      }}});
      const check=await terminal((await scheduler("run",{id:saved.task.id})).run_id);
      assert.equal(check.state,mode==="all"?"partial":"succeeded",JSON.stringify(check));
      assert.deepEqual(check.details.attempts.map(item=>[item.id,item.status]),[[primary,"failed"],[fallback,"succeeded"]]);
      const combined=fs.readFileSync(check.details.output_file,"utf8");
      assert(combined.includes(site.marker)&&combined.includes(primary)&&combined.includes(fallback));
    }
    assert.equal(site.hits.download,2);
    report.strategies={available:"succeeded",all:"partial",mockModelRequests:seen.length-analysisStart};
    assert.equal(report.strategies.mockModelRequests,4);
    report.checks.push("available_and_all_use_same_verified_artifact");
    site.holdNextRelease();
    const cancelled=(await scheduler("run",{id:task.id})).run_id;
    for(let attempt=0;site.hits.download<3;attempt++){
      if(attempt>=80)throw new Error("未观察到可取消的真实下载");
      await wait(150);
    }
    await scheduler("cancel",{id:cancelled});
    assert.equal((await terminal(cancelled)).state,"cancelled");
    assert(!fs.existsSync(path.join(output,"artifact-"+site.sha256+".txt")));
    const uncertain=await runNow();
    assert.equal(uncertain.state,"waiting_approval",JSON.stringify(uncertain));
    assert.equal(uncertain.code,"WORKFLOW_REVIEW_REQUIRED");
    assert.equal(site.hits.download,3);
    assert.equal(seen.length,9);
    report.checks.push("active_download_cancelled","uncertain_download_needs_review_without_replay");
  }
  report.checks.push("website_workflow_real_download","hash_verified","unchanged_skips_analysis");
}

async function verifyLiveSkillDraft(page,profile,env){
  const project=path.join(data,"skill fixture");
  fs.mkdirSync(project);
  fs.writeFileSync(path.join(project,"receipt.txt"),"VALID_FIXTURE_RECEIPT\n");
  await app.evaluate(({dialog},file)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[file]});},project);
  await page.getByRole("button",{name:"关闭",exact:true}).click();
  assert.equal((await page.evaluate(()=>window.localAgent.openProject())).canceled,false);
  await page.getByLabel("Chat model",{exact:true}).selectOption("profile:"+profile);
  await page.locator(".composer textarea").fill("请把下面的流程保存为 Skill 草稿。步骤是读取当前工程 receipt.txt，检查文件是否包含 VALID_FIXTURE_RECEIPT 并报告结果。使用技能名称 receipt-review，保持简短。");
  await page.locator(".send-button").click();
  const accept=page.getByRole("button",{name:"编辑并确认技能",exact:true});
  await Promise.race([
    accept.waitFor({timeout:260000}),
    page.locator(".error-banner").first().waitFor({timeout:260000}).then(async()=>{
      throw new Error(await page.locator(".error-banner").first().innerText());
    }),
  ]);
  const card=page.locator("[data-model-requests]").filter({has:accept});
  const requests=Number(await card.getAttribute("data-model-requests"));
  assert(requests>=1&&requests<=2);
  if(skillMock)report.mockModelRequests=requests;
  else{report.modelRequests=requests;report.model="gemma4:31b";}
  report.checks.push("composer_generated_structured_draft");
  await accept.click();
  const editor=page.getByRole("region",{name:"技能编辑器"});
  const name=await editor.getByLabel("技能标识",{exact:true}).inputValue();
  const manifest=await editor.locator("textarea").inputValue();
  assert(manifest.includes("receipt.txt"));
  assert(manifest.includes("VALID_FIXTURE_RECEIPT"));
  if(nativeParameters){
    await editor.getByRole("button",{name:"添加参数定义"}).click();
    await editor.getByLabel("参数标识",{exact:true}).fill("review_marker");
    await editor.getByLabel("显示名称",{exact:true}).fill("审阅标记");
    await editor.getByLabel("默认值",{exact:true}).fill("NATIVE_PARAMETER_VERIFIED");
  }
  await page.getByRole("dialog",{name:"创建技能",exact:true}).getByRole("button",{name:"保存技能",exact:true}).click();
  await editor.waitFor({state:"hidden"});
  const skill=await page.evaluate(name=>window.localAgent.readSkill(name,"global"),name);
  assert.equal(skill.enabled,false);
  assert.equal(skill.manifest,manifest);
  report.checks.push("confirmed_native_manifest","saved_disabled");
  if(nativeParameters){
    assert.equal(skill.parameters.fields[0].default,"NATIVE_PARAMETER_VERIFIED");
    await page.getByRole("button",{name:"启用",exact:true}).click();
    await page.getByRole("button",{name:"添加到任务中心",exact:true}).click();
    const center=page.getByRole("dialog",{name:"任务中心"});
    assert.equal(await center.getByLabel("审阅标记",{exact:true}).inputValue(),"NATIVE_PARAMETER_VERIFIED");
    await center.getByLabel("已保存的本地模型",{exact:true}).selectOption(profile);
    await center.getByLabel("授权文件或目录（相对路径，每行一个）",{exact:true}).fill("receipt.txt");
    await center.getByLabel("实际结果校验标记（可选）",{exact:true}).fill("VALID_FIXTURE_RECEIPT");
    await app.evaluate(({dialog})=>{dialog.showMessageBox=async()=>({response:1});});
    await center.getByRole("button",{name:"测试原生技能一次",exact:true}).click();
    await center.getByLabel("测试运行结果",{exact:true}).getByRole("status").filter({hasText:/^成功 ·/}).waitFor({timeout:60_000});
    assert.equal(nativeRequests,3);
    const data=await page.evaluate(()=>window.localAgent.scheduler("list"));
    assert.equal(data.tasks.length,0);
    await center.getByRole("button",{name:"授权并保存",exact:true}).click();
    await center.getByText("receipt-review",{exact:true}).waitFor();
    const persisted=(await page.evaluate(()=>window.localAgent.scheduler("list"))).tasks.find(item=>item.title==="receipt-review");
    assert.equal(persisted.options.native_skill.parameters.review_marker,"NATIVE_PARAMETER_VERIFIED");
    await closeApp();
    page=await launch(env);
    const scheduler=(op,payload={})=>page.evaluate(({op,payload})=>window.localAgent.scheduler(op,payload),{op,payload});
    for(let attempt=0;;attempt++){
      try{await scheduler("list");break;}
      catch(error){if(attempt>=100)throw error;await wait(200);}
    }
    const restored=(await scheduler("list")).tasks.find(item=>item.id===persisted.id);
    assert.deepEqual(restored.options.native_skill,persisted.options.native_skill);
    await page.evaluate(async({name,manifest,parameters})=>{
      await window.localAgent.enableSkill(name,false,"global");
      await window.localAgent.editSkill({name,manifest:manifest+"\nEdited after authorization.\n",edit:true,parameters},"global");
      await window.localAgent.enableSkill(name,true,"global");
    },{name,manifest,parameters:skill.parameters});
    const {run_id}=await scheduler("run",{id:persisted.id});
    let blocked;
    for(let attempt=0;attempt<50;attempt++){
      blocked=(await scheduler("list")).runs.find(item=>item.id===run_id);
      if(blocked?.state==="waiting_approval")break;
      await wait(200);
    }
    assert.equal(blocked?.code,"SKILL_AUTHORIZATION_CHANGED");
    assert.equal(nativeRequests,3);
    report.checks.push("native_schema_edit","native_skill_real_load_and_file_read","trial_keeps_schedule_unchanged","native_parameters_persisted");
    report.checks.push("native_parameters_restored_after_restart","edited_skill_denied_without_reapproval");
  }
}

let nativeRequests=0;
async function seedMockSkill(env){
  provider=createServer(async(req,res)=>{
    if(nativeParameters&&req.url==="/api/tags"){
      res.writeHead(200,{"Content-Type":"application/json"}).end(JSON.stringify({models:[{name:"skill-draft-fixture"}]}));return;
    }
    if(req.url!=="/v1/chat/completions"){res.writeHead(404).end();return;}
    const chunks=[];
    for await(const chunk of req)chunks.push(chunk);
    const body=JSON.parse(Buffer.concat(chunks).toString("utf8"));
    const {model}=body;
    if(model!=="skill-draft-fixture"){res.writeHead(400).end();return;}
    const content=JSON.stringify({name:"receipt-review",description:"Review the fixture receipt",instructions:"Read `receipt.txt` and check `VALID_FIXTURE_RECEIPT`."});
    const event=(delta,finish_reason)=>"data: "+JSON.stringify({id:"skill-draft-fixture",object:"chat.completion.chunk",created:1,
      model,choices:[{index:0,delta,finish_reason}]})+"\n\n";
    if(nativeParameters&&JSON.stringify(body.messages).includes("Declared Skill inputs")){
      const results=body.messages.filter(message=>message.role==="tool");
      const next=results.length===0?"skill":results.length===1?"read":undefined;
      if(!JSON.stringify(body.messages).includes("NATIVE_PARAMETER_VERIFIED"))return res.writeHead(400).end();
      nativeRequests++;
      res.writeHead(200,{"Content-Type":"text/event-stream"});
      if(next){
        const definition=body.tools.find(tool=>tool.function.name===next).function;
        const arguments_=next==="skill"?{id:"receipt-review"}:{
          [Object.keys(definition.parameters.properties).find(key=>/^(filePath|path|file_path)$/.test(key))]:"receipt.txt",
        };
        return res.end(event({role:"assistant",tool_calls:[{index:0,id:"call_"+next,type:"function",
          function:{name:next,arguments:JSON.stringify(arguments_)}}]},"tool_calls")+"data: [DONE]\n\n");
      }
      if(!JSON.stringify(results.at(-1)).includes("VALID_FIXTURE_RECEIPT"))return res.destroy();
      return res.end(event({role:"assistant",content:"VALID_FIXTURE_RECEIPT"},null)+event({},"stop")+"data: [DONE]\n\n");
    }
    res.writeHead(200,{"Content-Type":"text/event-stream"}).end(event({role:"assistant",content},null)+event({},"stop")+"data: [DONE]\n\n");
  });
  await new Promise(resolve=>provider.listen(0,"127.0.0.1",resolve));
  const python=path.join(root,".venv","Scripts","python.exe");
  execFileSync(python,["-c",`
from contextlib import closing
from agent.persistence.store import SQLiteStore
import json, sys
connection={"connection_id":"fixture", "display_name":"Fixture", "provider_type":"ollama", "credential_reference":None,
            "enabled":True,"base_url":"http://127.0.0.1:"+sys.argv[1]}
profile={"model_profile_id":"skill-fixture", "display_name":"Skill fixture", "model_id":"skill-draft-fixture", "connection_id":"fixture"}
with closing(SQLiteStore()) as store:
    store.set_setting("models.catalog.v1",json.dumps({"connections":[connection],"profiles":[profile]}))
`,String(provider.address().port)],{env,cwd:root,encoding:"utf8"});
  return "skill-fixture";
}

async function run(){
  site=await startSite(slowLogin?{firstPageDelayMs:13_000}:{});
  const env=Object.fromEntries(Object.entries(process.env).filter(([name])=>!name.startsWith("LCA_")&&name!=="ELECTRON_RUN_AS_NODE"));
  Object.assign(env,{LCA_DATA_DIR:path.join(data,"agent"),LCA_DESKTOP_DATA_DIR:path.join(data,"desktop"),
    LCA_PROVIDER:"ollama",LCA_OLLAMA_URL:"http://127.0.0.1:1",LCA_TEST_LOOPBACK_SITE:"1"});
  const liveProfile=live||skillOnly?seedLiveProfile(env):skillMock?await seedMockSkill(env):undefined;
  const page=await launch(env);
  await page.getByRole("button",{name:"设置",exact:true}).click();
  if(skillOnly||skillMock){await verifyLiveSkillDraft(page,liveProfile,env);report.status="PASS";return;}
  await page.getByRole("button",{name:"凭据管理",exact:true}).click().catch(async error=>{
    report.settingsPanel=await page.locator(".settings-panel").innerText({timeout:1000}).catch(()=>"panel not mounted");
    throw error;
  });
  await page.getByRole("button",{name:"添加凭据",exact:true}).click();
  await page.getByLabel("凭据名称",{exact:true}).fill("发布站点验收");
  await page.getByLabel("站点地址",{exact:true}).fill(site.origin);
  await page.getByLabel("网站用户名",{exact:true}).fill(site.username);
  await page.getByLabel("网站密码",{exact:true}).fill(site.password);
  if(sessionReuse)await page.getByLabel("复用受保护登录会话",{exact:true}).check();
  await page.getByRole("button",{name:"保存凭据",exact:true}).click();
  await page.getByText("凭据已保存",{exact:true}).waitFor();
  const stored=fs.readFileSync(path.join(data,"desktop","website-credentials.json"),"utf8");
  assert(!stored.includes(site.password)&&!stored.includes(site.username));
  const result=await page.evaluate(()=>window.localAgent.websiteCredential("list"));
  assert.equal(result.entries.length,1);
  assert(!JSON.stringify(result.entries).includes(site.password)&&!JSON.stringify(result.entries).includes(site.username));
  await app.evaluate(({dialog})=>{dialog.showMessageBox=async()=>({response:1});});
  await page.getByRole("button",{name:"配置测试登录",exact:true}).click();
  for(const [label,value] of Object.entries({
    "登录页路径":"/login","用户名元素":"#user","密码元素":"#pass","登录按钮":"#sign-in","登录成功标记":"#ready",
  }))await page.getByLabel(label,{exact:true}).fill(value);
  await page.getByRole("button",{name:"测试登录",exact:true}).click();
  await page.getByText("通过实际页面标记确认登录成功",{exact:true}).waitFor();
  assert.equal(site.hits.login,1);
  assert.equal(site.hits.rejected,0);
  assert.equal(site.hits.lookups,1);
  assert.equal(site.hits.download,0);
  report.checks.push("encrypted_at_rest","redacted_renderer","actual_chromium_post","authenticated_page");
  if(slowLogin)report.checks.push("login_marker_returned_after_legacy_12_second_cutoff");
  if(live||process.argv.includes("--workflow"))await verifyWorkflow(page,result.entries[0],liveProfile,env);
  if(sessionReuse){
    assert.equal(site.hits.login,1);
    const stored=fs.readFileSync(path.join(data,"desktop","website-credentials.json"),"utf8");
    assert(!stored.includes(site.session));
    report.checks.push("protected_cookie_reuse_without_repeated_login");
  }
  report.hits=site.hits;
  report.status="PASS";
}

run().catch(error=>{report.error=String(error.stack||error).slice(0,1600);process.exitCode=1;}).finally(async()=>{
  try{await closeApp();}catch{report.status="FAIL";process.exitCode=1;}
  if(site)await site.close();
  if(provider){provider.closeAllConnections();await new Promise(resolve=>provider.close(resolve));}
  fs.writeFileSync(path.join(data,"report.json"),JSON.stringify(report,null,2));
  console.log(JSON.stringify({...report,dir:data}));
});
