/* Real Settings and two isolated Windows profiles. The provider is loopback-only. */
const assert=require("node:assert/strict");
const {randomBytes}=require("node:crypto");
const {createServer}=require("node:http");
const fs=require("node:fs");
const path=require("node:path");
const {_electron}=require("../../desktop/node_modules/playwright-core");
const {closeOwnedApplication}=require("./live_gui_guard.cjs");
const root=path.resolve(__dirname,"../..");
const reports=path.join(root,"validation-reports");
fs.mkdirSync(reports,{recursive:true});
const data=fs.mkdtempSync(path.join(reports,"v250-model-transfer-"));
const password="migration-"+randomBytes(12).toString("hex");
const secret=randomBytes(24).toString("hex");
const filename=path.join(data,"fixture-models.json");
const report={status:"FAIL",checks:[],requests:0,realModelRequests:0};
const server=createServer((req,res)=>{
  report.requests++;
  if(req.headers.authorization!=="Bearer "+secret||req.url!=="/v1/models"){res.writeHead(401).end();return;}
  res.setHeader("Content-Type","application/json");res.end(JSON.stringify({data:[{id:"fixture-model"}]}));
});
let app;

async function launch(profile){
  const folder=path.join(data,profile);
  const env=Object.fromEntries(Object.entries(process.env).filter(([name])=>!name.startsWith("LCA_")&&name!=="ELECTRON_RUN_AS_NODE"));
  Object.assign(env,{LCA_DATA_DIR:path.join(folder,"agent"),LCA_DESKTOP_DATA_DIR:path.join(folder,"desktop"),
    LCA_PROVIDER:"ollama",LCA_OLLAMA_URL:"http://127.0.0.1:1"});
  app=await _electron.launch({executablePath:require("../../desktop/node_modules/electron"),args:[path.join(root,"desktop"),"--disable-gpu"],env});
  const page=await app.firstWindow();page.setDefaultTimeout(25000);
  await page.getByRole("button",{name:"设置",exact:true}).click();
  await page.getByRole("button",{name:"模型与连接",exact:true}).click().catch(async error=>{
    report.settingsPanel=await page.locator(".settings-panel").innerText({timeout:1000}).catch(()=>"panel not mounted");
    throw error;
  });
  return page;
}

async function close(){
  if(!app)return;
  const result=await closeOwnedApplication(app,app.process());app=null;
  assert(!result.forced);
}

const request=(page,op,payload={})=>page.evaluate(({op,payload})=>window.localAgent.taskRequest("",op,payload),{op,payload});
async function run(){
  await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
  const connection={connection_id:"transfer-fixture",display_name:"Migration fixture",provider_type:"openai_compatible",
    base_url:"http://127.0.0.1:"+server.address().port+"/v1",credential_reference:"connection-transfer-fixture",enabled:true};
  let page=await launch("source");
  const saved=(await request(page,"task.catalog.get")).payload;
  const profile={model_profile_id:"transfer-profile",connection_id:connection.connection_id,model_id:"fixture-model",display_name:"Migration test model",max_output_tokens:1024};
  await request(page,"task.credential.set",{connection_id:connection.connection_id,api_key:secret});
  await request(page,"task.catalog.update",{catalog:{connections:[...saved.catalog.connections,connection],profiles:[...saved.catalog.profiles,profile]}});
  await close();page=await launch("source");
  await app.evaluate(({dialog},file)=>{dialog.showSaveDialog=async()=>({canceled:false,filePath:file});},filename);
  await page.getByRole("button",{name:"导入与导出",exact:true}).click();
  const transfer=page.getByRole("group",{name:"模型配置迁移"});
  await transfer.getByLabel("导出范围").selectOption("profile");
  await transfer.getByLabel("导出项目").selectOption(profile.model_profile_id);
  await transfer.getByText("加密携带 API Key",{exact:true}).click();
  await transfer.getByLabel("独立导出密码").fill(password);
  await transfer.getByRole("button",{name:"导出模型配置"}).click();
  await transfer.getByText("配置包已保存",{exact:true}).waitFor();
  const raw=fs.readFileSync(filename,"utf8"),portable=JSON.parse(raw);
  assert(!raw.includes(secret)&&!raw.includes(password));
  assert.deepEqual(portable.catalog.profiles.map(model=>model.model_id),["fixture-model"]);
  assert.equal(portable.catalog.connections[0].credential_reference,null);
  await close();page=await launch("destination");
  const before=(await request(page,"task.catalog.get")).payload.catalog;
  await app.evaluate(({dialog},file)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[file]});},filename);
  await page.getByRole("button",{name:"导入与导出",exact:true}).click();
  await page.getByRole("button",{name:"选择导入文件"}).click();
  const preview=page.getByRole("region",{name:"模型配置导入预览"});
  await preview.getByText(/Migration test model/).waitFor();
  await preview.getByLabel("迁移密码").fill("incorrect fixture password");
  await preview.getByRole("button",{name:"确认导入"}).click();
  await page.getByRole("alert").filter({hasText:/密码错误/}).waitFor();
  assert.deepEqual((await request(page,"task.catalog.get")).payload.catalog,before);
  assert(!fs.existsSync(path.join(data,"destination","desktop","model-secrets.json")));
  await preview.getByLabel("迁移密码").fill(password);
  await preview.getByRole("button",{name:"确认导入"}).click();
  await page.getByText(/模型配置已导入/).waitFor();
  const after=(await request(page,"task.catalog.get")).payload.catalog;
  const newConnection=after.connections.find(item=>item.base_url===connection.base_url);
  assert(newConnection&&newConnection.connection_id!==connection.connection_id);
  assert.deepEqual(after.connections.slice(0,before.connections.length),before.connections);
  assert.notEqual(fs.readFileSync(path.join(data,"source","desktop","model-secrets.json"),"utf8"),
    fs.readFileSync(path.join(data,"destination","desktop","model-secrets.json"),"utf8"));
  assert(!fs.readFileSync(path.join(data,"destination","desktop","model-secrets.json"),"utf8").includes(secret));
  assert.equal((await request(page,"task.connection.test",{connection_id:newConnection.connection_id})).payload.online,true);
  assert(report.requests>0);
  report.checks.push("selected_profile_export","encrypted_payload","wrong_password_preserves_catalog","reprotected_destination","authenticated_loopback_models");
  report.status="PASS";
}

run().catch(error=>{report.error=String(error.stack||error).slice(0,1600);process.exitCode=1;}).finally(async()=>{
  await close().catch(()=>{report.status="FAIL";process.exitCode=1;});
  server.closeAllConnections();if(server.listening)await new Promise(resolve=>server.close(resolve));
  fs.writeFileSync(path.join(data,"report.json"),JSON.stringify(report,null,2));
  console.log(JSON.stringify({...report,dir:data}));
});
