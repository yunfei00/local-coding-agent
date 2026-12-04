/* Real Settings, Chromium, credentials and loopback HTTP. No model calls. */
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const {_electron}=require("../../desktop/node_modules/playwright-core");
const {startSite}=require("../../manual-fixtures/v2.5.0-automation/site.cjs");
const {closeOwnedApplication}=require("./live_gui_guard.cjs");
const root=path.resolve(__dirname,"../..");
const directory=path.join(root,"validation-reports");
fs.mkdirSync(directory,{recursive:true});
const data=fs.mkdtempSync(path.join(directory,"v250-website-"));
const report={status:"FAIL",modelRequests:0,checks:[]};
let app,site;

async function run(){
  site=await startSite();
  const env=Object.fromEntries(Object.entries(process.env).filter(([name])=>!name.startsWith("LCA_")&&name!=="ELECTRON_RUN_AS_NODE"));
  Object.assign(env,{LCA_DATA_DIR:path.join(data,"agent"),LCA_DESKTOP_DATA_DIR:path.join(data,"desktop"),
    LCA_PROVIDER:"ollama",LCA_OLLAMA_URL:"http://127.0.0.1:1",LCA_TEST_LOOPBACK_SITE:"1"});
  app=await _electron.launch({executablePath:require("../../desktop/node_modules/electron"),args:[path.join(root,"desktop"),"--disable-gpu"],env});
  const page=await app.firstWindow();
  page.setDefaultTimeout(20000);
  await page.getByRole("button",{name:"Settings",exact:true}).click();
  await page.getByRole("button",{name:"凭据管理",exact:true}).click().catch(async error=>{
    report.settingsPanel=await page.locator(".settings-panel").innerText({timeout:1000}).catch(()=>"panel not mounted");
    throw error;
  });
  await page.getByLabel("凭据名称",{exact:true}).fill("发布站点验收");
  await page.getByLabel("站点 Origin",{exact:true}).fill(site.origin);
  await page.getByLabel("网站用户名",{exact:true}).fill(site.username);
  await page.getByLabel("网站密码",{exact:true}).fill(site.password);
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
  report.hits=site.hits;
  report.status="PASS";
}

run().catch(error=>{report.error=String(error.stack||error).slice(0,1600);process.exitCode=1;}).finally(async()=>{
  if(app){
    const closed=await closeOwnedApplication(app,app.process());
    if(closed.forced){report.status="FAIL";process.exitCode=1;}
  }
  if(site)await site.close();
  fs.writeFileSync(path.join(data,"report.json"),JSON.stringify(report,null,2));
  console.log(JSON.stringify({...report,dir:data}));
});
