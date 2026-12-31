// Isolated Electron and the pinned OpenCode runtime. Only the model is simulated.
const assert=require("node:assert/strict");
const path=require("node:path");
const fs=require("node:fs");
const http=require("node:http");
const {_electron}=require("../../desktop/node_modules/playwright-core");
const root=path.resolve(__dirname,"../..");
const reports=path.join(root,"validation-reports");
fs.mkdirSync(reports,{recursive:true});
const dir=fs.mkdtempSync(path.join(reports,"personal-"));
const desktop=path.join(dir,"desktop"),agent=path.join(dir,"agent");
const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>!key.startsWith("LCA_")&&key!=="ELECTRON_RUN_AS_NODE"));
let app,page;
const name="personal-fixture";
const checks=[],requests=[];
const service=http.createServer(async(req,res)=>{
  if(req.url==="/api/tags")return res.writeHead(200,{"Content-Type":"application/json"}).end(JSON.stringify({models:[{name,model:name}]}));
  if(req.url==="/api/show")return res.writeHead(200,{"Content-Type":"application/json"}).end(JSON.stringify({capabilities:["completion","tools"]}));
  if(req.url!=="/v1/chat/completions")return res.writeHead(404).end();
  let raw="";for await(const chunk of req)raw+=chunk;
  const body=JSON.parse(raw);
  const input=JSON.stringify(body.messages);
  requests.push({model:body.model,input,tools:body.tools?.length||0,plugin:/release-notes/.test(raw)});
  const send=(content,finish_reason=null)=>res.write("data: "+JSON.stringify({id:"isolated",object:"chat.completion.chunk",model:name,choices:[{index:0,delta:content,finish_reason}]})+"\n\n");
  res.writeHead(200,{"Content-Type":"text/event-stream"});
  if(input.includes("等待信号")){
    send({role:"assistant",content:"开始生成"});
    const t=setInterval(()=>send({content:"."}),200);res.on("close",()=>clearInterval(t));return;
  }
  const answer=input.includes("继续提问")&&input.includes("初次提问")&&input.includes("收到问题")?"上下文正确":
    "收到问题 ![图片](http://127.0.0.1:1/blocked)\n\n### 具体策略\n\n- **第一步：**检查配置\n\n\n- **“第二步”**验证结果\n\n- **第三步：**保存报告\n\n输入 $\\rightarrow$ 输出。";
  send({role:"assistant",content:answer});send({},"stop");res.end("data: [DONE]\n\n");
});
const button=name=>page.getByRole("button",{name,exact:true});
const click=name=>button(name).click();
const label=name=>page.getByLabel(name,{exact:true});
async function launch(){
  app=await _electron.launch({executablePath:require("../../desktop/node_modules/electron"),args:[path.join(root,"desktop"),"--disable-gpu","--force-device-scale-factor=1"],cwd:root,
    env:{...env,LCA_DESKTOP_DATA_DIR:desktop,LCA_DATA_DIR:agent,LCA_PROVIDER:"ollama",LCA_OLLAMA_URL:"http://127.0.0.1:"+service.address().port,LCA_OLLAMA_MODEL:name,LCA_OPENAI_API_KEY:""}});
  page=await app.firstWindow();page.setDefaultTimeout(12000);
  page.on("pageerror",e=>console.error("Renderer error",e.message));
  const deadline=Date.now()+60000;
  while(true){
    const ready=await page.evaluate(async()=> (await window.localAgent.getProject().catch(()=>null))?.type==="project.loaded");
    if(ready)break;
    if(Date.now()>deadline)throw new Error("Desktop data service not ready");
    await page.waitForTimeout(150);
  }
  await app.evaluate(({BrowserWindow})=>{const w=BrowserWindow.getAllWindows()[0];w.unmaximize();w.setSize(1240,840);});
  await button("新聊天").waitFor();
}
async function snap(key){
  await page.mouse.move(1,1);await page.waitForTimeout(150);
  await page.screenshot({path:path.join(dir,key+".png")});
  const overflow=await page.locator(".personal-page,.personal-content,.personal-dialog,.personal-nav").evaluateAll(items=>items.filter(el=>el.scrollWidth-el.clientWidth>3).map(el=>el.className));
  assert.deepEqual(overflow,[]);
}
async function ask(question,expected){
  await label("聊天输入").fill(question);
  await click("发送");
  await page.waitForFunction(()=>!document.querySelector(".personal-chat .stop-button")&&document.querySelector(".personal-chat .message.agent"),null,{timeout:45000});
  const answer=await page.locator(".personal-chat .message.agent").last().innerText();
  assert(answer.includes(expected),answer);
}
async function main(){
  await new Promise(resolve=>service.listen(0,"127.0.0.1",resolve));
  await launch();
  await page.evaluate(()=>localStorage.setItem("lca-theme","light"));await page.reload();
  if(process.argv.includes("--public-market-only")){
    await click("插件");await click("插件市场");await click("加载市场");
    const panel=page.locator(".personal-content");
    const item=panel.locator(".space-card").filter({hasText:"build-web-apps"});
    await item.or(panel.getByRole("alert")).first().waitFor({timeout:95000});
    assert.equal(await panel.getByRole("alert").count(),0,await panel.innerText());
    await snap("market");
    await item.getByRole("button",{name:"选择技能"}).click();
    await click("清空选择");
    await page.getByRole("checkbox",{name:"frontend-testing-debugging"}).check();
    await click("确认安装");
    await page.getByRole("alert").or(page.getByText(/已安装。请在/)).first().waitFor({timeout:220000});
    assert.equal(await page.getByRole("alert").count(),0,(await page.getByRole("alert").allTextContents()).join(" "));
    const plugin=await page.evaluate(async()=>(await window.localAgent.plugins("list")).find(p=>p.name==="build-web-apps"));
    assert.deepEqual(plugin.skills,["frontend-testing-debugging"]);
    assert.match(plugin.origin,/^openai\/plugins@[0-9a-f]{40}$/);
    assert.equal(plugin.enabled,false);
    checks.push("public GitHub marketplace downloaded, verified and disabled "+plugin.origin);
    await page.getByRole("button",{name:/已安装 · 1/}).click();
    await snap("installed");
    await page.on("dialog",d=>d.accept());await click("卸载");
    await page.getByText("还没有安装插件",{exact:true}).waitFor();
    assert.equal(requests.length,0);
    return;
  }
  await button("新聊天").waitFor();await click("新聊天");
  await page.waitForFunction(()=>!!document.querySelector(".personal-chat select option[value]:not([value=''])"),null,{timeout:30000});
  await snap("start");
  const id=await page.evaluate(async origin=>{
    const api=window.localAgent;
    const {payload:{catalog}}=await api.taskRequest("","task.catalog.get");
    const id="personal-api";
    catalog.connections.push({connection_id:id,display_name:"本机演示",provider_type:"openai_compatible",base_url:origin+"/v1",credential_reference:null,enabled:true});
    catalog.profiles.push({model_profile_id:id,connection_id:id,model_id:"personal-fixture",display_name:"会话演示"});
    const reply=await api.taskRequest("","task.catalog.update",{catalog,chat_default:id});
    if(reply.type!=="task.loaded")throw new Error("Failed to prepare isolated profile");
    return id;
  },"http://127.0.0.1:"+service.address().port);
  await page.reload();
  await click("新聊天");
  await label("聊天模型").selectOption("profile:"+id);
  await ask("初次提问","收到问题");
  assert.equal(await page.locator(".personal-chat .message.agent img").count(),0);
  const reply=page.locator(".personal-chat .message.agent .chat-markdown").first();
  const layout=await reply.evaluate(el=>{
    const items=[...el.querySelectorAll("li")];
    return {
      text:el.innerText,arrow:el.querySelector(".katex .katex-html")?.innerText,
      labels:items.map(li=>li.querySelector("strong")?.textContent),
      offsets:items.map(li=>li.querySelector("strong").getBoundingClientRect().top-li.getBoundingClientRect().top),
      gaps:items.slice(1).map((li,i)=>li.getBoundingClientRect().top-items[i].getBoundingClientRect().bottom),
    };
  });
  assert.deepEqual(layout.labels,["第一步：","“第二步”","第三步："]);
  assert(!layout.text.includes("**")&&layout.arrow?.includes("→"));
  assert(layout.offsets.every(gap=>Math.abs(gap)<10)&&layout.gaps.every(gap=>gap>=0&&gap<14),JSON.stringify(layout));
  checks.push("Chinese Markdown, visible arrow, bullet baselines and compact paragraph spacing");
  await ask("继续提问","上下文正确");
  assert.equal(requests.length,2);
  assert(requests.every(x=>x.model===name&&!x.tools));
  const session=await page.evaluate(async()=> (await window.localAgent.getProject()).payload);
  assert(!session.project&&!session.active_thread);
  const usage=await page.evaluate(async()=> (await window.localAgent.taskRequest("","task.catalog.get")).payload.global_usage);
  assert.equal(usage.api_calls,2);
  checks.push("project-free OpenCode, budget and history");
  await snap("chat");
  await button("保存到资料空间").last().click();
  await page.getByText("已保存到资料空间",{exact:true}).waitFor();
  await click("新聊天");
  await label("聊天模型").selectOption("profile:"+id);
  await label("聊天输入").fill("等待信号");await click("发送");
  await page.getByText(/开始生成/).last().waitFor({timeout:40000});
  assert(await button("切换到聊天 初次提问").isDisabled());
  assert(await button("设置").isDisabled());
  await click("停止");await page.getByText("已停止生成",{exact:true}).waitFor({timeout:30000});
  assert(!requests.at(-1).input.includes("初次提问"));
  checks.push("new chat isolation and stop");
  await click("资料空间");await page.getByText("上下文正确",{exact:true}).first().waitFor();
  await click("新建笔记");await label("标题").fill("项目规范");await label("正文").fill("独立资料 secret-local-note");
  await click("保存资料");await page.getByText("项目规范",{exact:true}).waitFor();
  await page.locator('.personal-content input[type=file]').setInputFiles({name:"example.txt",mimeType:"text/plain",buffer:Buffer.from("imported content")});
  await page.getByText("example.txt",{exact:true}).waitFor();
  await snap("space");await page.getByText("项目规范",{exact:true}).click();await click("带入聊天");
  assert.match(await label("聊天输入").inputValue(),/secret-local-note/);
  assert.equal(requests.length,3);
  checks.push("saved reply, note, file import and unsent draft");
  await click("财务");await click("记一笔");
  await label("金额（元）").fill("88.26");await label("分类").fill("交通");await label("备注").fill("test-entry-local");await click("保存记录");
  await page.getByText(/test-entry-local/).waitFor();
  await click("设置预算");await label("每月支出上限（元）").fill("500");await click("保存预算");
  await page.getByText(/411\.74/).waitFor();await snap("finance");
  assert(!fs.readFileSync(path.join(desktop,"personal-finance.json"),"utf8").includes("test-entry-local"));
  assert(!fs.readFileSync(path.join(desktop,"personal-space.json"),"utf8").includes("secret-local-note"));
  await click("带入聊天");assert.doesNotMatch(await label("聊天输入").inputValue(),/test-entry-local/);
  assert.equal(requests.length,3);
  checks.push("encrypted financial ledger, budget and private summary");
  await click("插件");await page.getByText("发布助手",{exact:true}).waitFor();await snap("plugins");
  await click("连接 GitHub");await page.getByRole("heading",{name:"浏览器设备码授权"}).waitFor();
  await snap("github");await page.keyboard.press("Escape");
  await click("插件市场");await label("市场仓库").fill("../invalid");await click("加载市场");
  await page.getByText(/请输入 GitHub 仓库/).waitFor();
  await click("本地插件");
  checks.push("GitHub account dialog and offline rejection of invalid marketplace source");
  const release=page.locator(".space-card").filter({hasText:"发布助手"});
  await release.getByRole("button",{name:"安装",exact:true}).click();
  await app.evaluate(({dialog})=>{dialog.showMessageBox=async()=>({response:1});});
  await click("启用插件");await button("停用").waitFor();
  await click("更多功能");await click("自定义边栏");await snap("customize");
  await page.getByRole("checkbox",{name:"财务",exact:true}).uncheck();
  await click("上移资料空间");await click("完成");
  assert.equal(await button("财务").count(),0);
  await app.close();app=undefined;await launch();
  await button("切换到聊天 初次提问").waitFor();
  assert.equal(await page.locator(".chat-history-list>div").count(),2);
  const encrypted=fs.readFileSync(path.join(desktop,"personal-chats.json"),"utf8");
  assert(!encrypted.includes("初次提问")&&!encrypted.includes("上下文正确"));
  const saved=await page.evaluate(async()=>(await window.localAgent.personalData("chats")).content);
  assert(!saved.includes("secret-local-note")&&!saved.includes("test-entry-local"));
  await click("切换到聊天 等待信号");
  await page.getByText("已停止生成",{exact:true}).waitFor();
  await click("删除聊天 等待信号");await click("确认删除");
  await button("切换到聊天 等待信号").waitFor({state:"detached"});
  await click("切换到聊天 初次提问");
  assert.equal(await label("聊天模型").inputValue(),"profile:"+id);
  assert.equal(await page.locator(".personal-chat .message.agent").count(),2);
  await page.getByText("上下文正确",{exact:true}).waitFor();
  checks.push("encrypted chat restore after restart, cancelled chat deletion, no unsent drafts");
  assert.equal(await button("财务").count(),0);
  await click("更多功能");await click("财务");await page.getByText(/test-entry-local/).waitFor();
  await click("资料空间");await page.getByText("项目规范",{exact:true}).waitFor();
  assert.equal(requests.length,3);
  await click("Go back");
  const project=path.join(dir,"plugin project");
  fs.mkdirSync(project);
  await app.evaluate(({dialog},file)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[file]});},project);
  assert.equal((await page.evaluate(()=>window.localAgent.openProject("profile:personal-api"))).canceled,false);
  await page.getByLabel("Chat model",{exact:true}).selectOption("profile:"+id);
  await page.evaluate(()=>{window.localAgent.onAgentEvent(e=>{
    if(["turn.completed","turn.failed","turn.cancelled"].includes(e.type))window.finalTurn=e.type;
  });});
  await page.locator(".composer textarea").fill("请直接回复确认。");
  await page.locator(".composer .send-button").click();
  await page.waitForFunction(()=>window.finalTurn,null,{timeout:45000});
  assert.equal(await page.evaluate(()=>window.finalTurn),"turn.completed");
  assert(requests.some(x=>x.plugin&&x.tools),"OpenCode did not advertise the enabled plugin skill");
  assert(!requests.some(x=>x.input.includes("secret-local-note")||x.input.includes("test-entry-local")||x.input.includes("初次提问")&&x.tools));
  checks.push("project OpenCode discovers approved plugin without sharing personal data");
  await click("插件");await click("停用");await page.on("dialog",d=>d.accept());await click("卸载");
  await page.locator(".space-card").filter({hasText:"发布助手"}).getByRole("button",{name:"安装",exact:true}).waitFor();
  checks.push("plugin lifecycle, customization and restart persistence");
  await click("切换到聊天 初次提问");
  await ask("继续提问，重启后","上下文正确");
  assert.equal(requests.at(-1).tools,0);
  await label("聊天输入").fill("尚未发送的草稿");
  const beforeMove=requests.length;
  await click("添加到项目");
  await snap("project-picker");
  await page.getByRole("dialog").getByRole("button",{name:/plugin project/}).click();
  await page.locator(".personal-chat").waitFor({state:"detached"});
  await button("切换到聊天 初次提问").waitFor({state:"detached"});
  const transferred=await page.evaluate(async()=> (await window.localAgent.getProject()).payload);
  assert.equal(transferred.active_thread.title,"初次提问");
  assert.equal(transferred.active_thread.active_model,"profile:"+id);
  assert.equal(transferred.messages.length,6);
  assert.deepEqual(transferred.messages.map(m=>m.role),["user","assistant","user","assistant","user","assistant"]);
  assert.equal(transferred.threads.length,2);
  assert.equal(await page.locator(".message.agent .chat-markdown img").count(),0);
  assert.equal(requests.length,beforeMove);
  assert.equal(await page.locator(".composer textarea").inputValue(),"尚未发送的草稿");
  await page.evaluate(()=>{window.finalTurn=undefined;});
  await page.locator(".composer textarea").fill("继续提问，转入项目后");
  await page.locator(".composer .send-button").click();
  await page.waitForFunction(()=>window.finalTurn,null,{timeout:45000});
  assert.equal(await page.evaluate(()=>window.finalTurn),"turn.completed");
  const next=requests.at(-1);
  assert(next.tools&&next.input.includes("初次提问")&&next.input.includes("上下文正确"));
  assert(!next.input.includes("secret-local-note")&&!next.input.includes("等待信号"));
  await app.close();app=undefined;await launch();
  assert.equal(await page.locator(".chat-history-list").count(),0);
  const reopened=await page.evaluate(async()=> (await window.localAgent.getProject()).payload);
  assert.equal(reopened.active_thread.id,transferred.active_thread.id);
  assert.equal(reopened.messages.length,8);
  assert.equal(requests.length,beforeMove+1);
  checks.push("move into an existing project without replay, continue with context, restart without duplication");
}
main().then(()=>console.log({checks,dir})).catch(async e=>{
  console.error({checks,dir},e);process.exitCode=1;
  if(page)await page.screenshot({path:path.join(dir,"failure.png")}).catch(()=>{});
}).finally(async()=>{if(app)await app.close();service.close();service.closeAllConnections();});
