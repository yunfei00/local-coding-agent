/* Real Electron/Renderer/Agent smoke with an isolated local provider and data. */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");
const net = require("node:net");
const { execFileSync, spawn } = require("node:child_process");
const { _electron } = require("../../desktop/node_modules/playwright-core");

const root = path.resolve(__dirname, "../..");
const reportDir = path.join(root, "validation-reports");
const productUi = process.argv.includes("--product-ui");
const reportName = productUi ? "desktop-product-ui.json" : "desktop-smoke.json";
fs.mkdirSync(reportDir, {recursive: true});
const data = fs.mkdtempSync(path.join(os.tmpdir(), "lca-ui-"));
const project = path.join(data, "calculator-project");
fs.mkdirSync(project);
fs.writeFileSync(path.join(project, "README.md"), "# Calculator\nLocal smoke fixture\n");
execFileSync("git", ["init", "-q", "-b", "main"], {cwd: project});
fs.writeFileSync(path.join(project, "calculator.py"), "def add(a,b):\n    return a - b\n");
fs.writeFileSync(path.join(project, ".gitignore"), "__pycache__/\n.venv/\n");
fs.mkdirSync(path.join(project, "tests"));
fs.writeFileSync(path.join(project, "tests/test_calc.py"), "import unittest\nfrom calculator import add\nclass Calc(unittest.TestCase):\n def test_add(self): self.assertEqual(add(2,3),5)\n");
for (const args of [["config","user.name","Smoke"],["config","user.email","smoke@example.test"],["add","."],["commit","-qm","fixture"]]) execFileSync("git", args, {cwd:project});
let rejectModels = false;
let protectedCredentialSeen = false;
let mcpProcess;
let blockPlanning = false;
let planningRequests = 0;
let queuedResponseHeld = false;
const modelRequests = [];
const checks = [];
const skipped = [];
const errors = [];
function writeSuccess() {
  assert.deepEqual(errors, []);
  const report = JSON.stringify({ok: true, checks, skipped}, null, 2);
  console.log(report);
  fs.writeFileSync(path.join(reportDir, reportName), report);
}
const provider = http.createServer((req, res) => {
  if (req.url === "/api/tags") {res.writeHead(200, {"Content-Type":"application/json"}); return res.end(JSON.stringify({models:[{name:"gpt-oss:20b"},{name:"task-executor"}]}));}
  if (req.url.endsWith("/models")) {
    if (req.headers.authorization === "Bearer mock-only-not-a-real-key") protectedCredentialSeen = true;
    res.writeHead(rejectModels ? 503 : 200, {"Content-Type": "application/json"});
    return res.end(JSON.stringify(rejectModels ? {error: {message: "Intentional startup failure"}} : {data: [{id: "smoke-coder"},{id:"DeepSeek-V4-Flash-SaaS"}]}));
  }
  let body = "";
  req.on("data", chunk => body += chunk);
  req.on("end", () => {
    const payload = JSON.parse(body || "{}");
    if (req.url.endsWith("/chat") || req.url.endsWith("/chat/completions")) modelRequests.push({url:req.url,model:payload.model});
    if (req.url === "/api/show") {res.writeHead(200, {"Content-Type":"application/json"}); return res.end(JSON.stringify({capabilities:["tools"]}));}
    if (req.url === "/api/chat") {
      if (payload.model === "task-planner" && blockPlanning) {
        planningRequests++;
        res.writeHead(200, {"Content-Type":"application/x-ndjson"});
        res.write(JSON.stringify({message:{content:""},done:false}) + "\n");
        return;
      }
      let message = {content:"Task implementation complete"};
      if (payload.model === "gpt-oss:20b") message.content = "Selected local model received the chat.";
      else if (payload.model === "task-planner") message.content = JSON.stringify({steps:[{description:"Fix calculator using actual tools"}]});
      else if (payload.model === "task-reviewer") message.content = "Tests passed; review isolated Diff before Git actions.";
      else if (!payload.messages.some(m => m.role === "tool" && (m.name === "apply_patch" || m.tool_name === "apply_patch"))) message = {content:"", tool_calls:[{function:{name:"apply_patch", arguments:{path:"calculator.py", old_text:"return a - b", new_text:"return a + b"}}}]};
      res.writeHead(200, {"Content-Type":"application/x-ndjson"});
      return res.end(JSON.stringify({message, done:true, prompt_eval_count:120, eval_count:30}) + "\n");
    }
    const first = payload.messages?.[0]?.content;
    const syntheticProbe = Array.isArray(first) && first[0]?.text?.includes("Read the image as data");
    if (first === "Reply with LCA_OK only." || syntheticProbe || payload.tools?.some(t => t.function.name === "lca_diagnostic_echo")) {
      let message = {content:"LCA_OK"};
      if (syntheticProbe) {
        const image = Buffer.from(first[1].image_url.url.split(",")[1], "base64");
        assert.equal(image.subarray(0,2).toString("hex"), "ffd8");
        // Deliberately cannot recognize the hidden random check. HTTP 200 must FAIL vision.
        message.content = JSON.stringify({title:"LCA Vision Test",button_color:"blue",button_text:"Settings",input_boxes:1,check_text:"CHECK-WRONG"});
      }
      if (payload.tools) message = {content:null,tool_calls:[{id:"diagnostic",type:"function",function:{name:"lca_diagnostic_echo",arguments:'{"value":"LCA_OK"}'}}]};
      res.writeHead(200, {"Content-Type":"application/json"});
      return res.end(JSON.stringify({choices:[{message,finish_reason:payload.tools ? "tool_calls" : "stop"}],usage:{prompt_tokens:12,completion_tokens:8}}));
    }
    const prompt = payload.messages?.filter(m => m.role === "user").at(-1)?.content ?? "";
    for (const message of payload.messages ?? []) for (const item of message.tool_calls ?? []) assert.equal(typeof item.function.arguments, "string", "OpenAI wire tool arguments must be JSON strings");
    res.writeHead(200, {"Content-Type": "text/event-stream"});
    if (payload.model === "api-reviewer") {
      if(prompt.includes('Unified queued question') && !queuedResponseHeld){
        queuedResponseHeld=true;
        return setTimeout(()=>res.end('data: '+JSON.stringify({choices:[{delta:{content:'第一部分回答完成。'},finish_reason:'stop'}]})+'\n\ndata: [DONE]\n\n'),1500);
      }
      let delta = {content:"Review verified tests and Diff."};
      if (prompt.includes('Unified question')) {
        delta={content:'装饰器通过包装函数添加行为；无需修改工程或创建计划。'};
      } else if(prompt.includes('Unified acceptance') || prompt.includes('Unified follow-up')) {
        const seen=name=>payload.messages.some(m=>m.role==='tool' && m.name===name);
        let name,args;
        if(prompt.includes('Unified acceptance') && !seen('agent_plan')) {name='agent_plan';args={steps:[{description:'Inspect, implement and independently verify calculator change'}]};}
        else if(prompt.includes('Unified acceptance') && !seen('apply_patch')) {name='apply_patch';args={path:'calculator.py',old_text:'return a - b',new_text:'return a + b  # unified'};}
        else if(prompt.includes('Unified follow-up') && !seen('write_file')) {name='write_file';args={path:'UNIFIED_FOLLOWUP.md',content:'Unified follow-up verified\n'};}
        delta=name?{tool_calls:[{index:0,id:'unified-'+name,type:'function',function:{name,arguments:JSON.stringify(args)}}]}:{content:'实际修改完成，等待程序独立验证；中文交付报告。'};
      } else if (prompt.includes('Conversation acceptance')) {
        const followup=prompt.includes('Append native follow-up');
        const name=followup?'write_file':'apply_patch';
        if(!payload.messages.some(m=>m.role==='tool' && m.name===name)) {
          const args=followup?{path:'FOLLOWUP.md',content:'Native conversation continuation verified\n'}:{path:'calculator.py',old_text:'return a - b',new_text:'return a + b  # conversation'};
          delta={tool_calls:[{index:0,id:'conversation-'+name,type:'function',function:{name,arguments:JSON.stringify(args)}}]};
        } else delta={content:'Actual change complete; independently verify tests and Diff.'};
      }
      else if (prompt.includes("M1 Single Agent")) {
        const results = payload.messages.filter(m => m.role === "tool");
        const seen = name => results.filter(m => m.name === name);
        let name, args;
        if (!seen("read_file").length) {name="read_file"; args={path:"calculator.py"};}
        else if (!seen("run_command").length) {name="run_command"; args={command:"uv run --no-project python -m unittest discover -s tests -v"};}
        else if (!seen("apply_patch").length) {name="apply_patch"; args={path:"calculator.py",old_text:"return a - b",new_text:"return a + b  # M1 fix"};}
        else if (seen("run_command").length < 2) {name="run_command"; args={command:"uv run --no-project python -m unittest discover -s tests -v"};}
        else if (!seen("git_diff").length) {name="git_diff"; args={};}
        if (name) delta={tool_calls:[{index:0,id:`m1-call-${results.length}`,type:"function",function:{name,arguments:JSON.stringify(args)}}]};
        else delta={content:"M1 Single Agent repaired calculator after actual failing tests, reran tests and inspected Diff."};
      }
      else if (payload.tools?.some(t => t.function.name === "submit_plan")) delta = {content:JSON.stringify({steps:[{description:"Fix calculator addition and run independent tests"}]})};
      else if (payload.tools?.some(t => t.function.name === "apply_patch")) {
        if (!payload.messages.some(m => m.role === "tool")) delta = {tool_calls:[{index:0,id:"api-patch",type:"function",function:{name:"apply_patch",arguments:JSON.stringify({path:"calculator.py",old_text:"return a - b",new_text:"return a + b"})}}]};
        else delta = {content:"Calculator implementation complete."};
      }
      res.write("data: " + JSON.stringify({choices:[{delta,finish_reason:delta.tool_calls ? "tool_calls" : "stop"}],usage:{prompt_tokens:100,completion_tokens:20}}) + "\n\n");
      return res.end("data: [DONE]\n\n");
    }
    const send = (text, finish = null) => res.write("data: " + JSON.stringify({choices: [{index: 0, delta: {content: text}, finish_reason: finish}]}) + "\n\n");
    if (prompt.includes("invalid-json-smoke")) {
      const repairing = payload.messages.some(m => m.role === "system" && String(m.content).includes("Runtime protocol feedback"));
      if (!repairing) {
        res.write("data: " + JSON.stringify({choices:[{delta:{content:"DISCARD_PARTIAL_🙂",tool_calls:[{index:0,id:"invalid",type:"function",function:{name:"write_file",arguments:'{"path":"must-not-exist.py",'}}]},finish_reason:"tool_calls"}],usage:{prompt_tokens:100,completion_tokens:20}}) + "\n\n");
      } else send("RECOVERED_VALID_JSON: invalid call was not executed.","stop");
      return res.end("data: [DONE]\n\n");
    }
    const wantedTool = prompt.includes("mcp-smoke-stdio") ? "mcp__smoke_stdio__echo" : prompt.includes("mcp-smoke-http") ? "mcp__smoke_http__echo" : prompt.includes("read-real-fixture") ? "read_file" : null;
    if (wantedTool && payload.messages.at(-1)?.role !== "tool") {
      assert(payload.tools.some(tool => tool.function.name === wantedTool), `Tool unavailable: ${wantedTool}`);
      res.write("data: " + JSON.stringify({choices: [{index: 0, delta: {tool_calls: [{index: 0, id: "smoke-call", type: "function", function: {name: wantedTool, arguments: JSON.stringify(wantedTool === "read_file" ? {path: "README.md"} : {message: "local MCP smoke"})}}]}, finish_reason: "tool_calls"}]}) + "\n\n");
      return res.end("data: [DONE]\n\n");
    }
    if (prompt.includes("slow-stream")) {
      const timer = setInterval(() => send("Working… "), 200);
      const end = setTimeout(() => { clearInterval(timer); send("done", "stop"); res.end("data: [DONE]\n\n"); }, 30000);
      res.on("close", () => {clearInterval(timer); clearTimeout(end);});
    } else {
      send("### Completed\n\nRead the project and checked the requested context.\n\n```python\nprint('local agent')\n```\n\n| Check | Result |\n| --- | --- |\n| Local runtime | Ready |\n");
      send("", "stop");
      res.end("data: [DONE]\n\n");
    }
  });
});

async function toggleSettings(page) {
  if (await page.locator(".settings-panel").isVisible()) await page.locator(".settings-header").getByRole("button",{name:"关闭",exact:true}).click();
  else await page.getByRole("button",{name:"设置",exact:true}).click();
}

async function checkProductSettings(page, restart, screenshot) {
  // Exercise the actual Settings form, not only the IPC configuration endpoint.
  await toggleSettings(page);
  const button=name=>page.getByRole("button",{name,exact:true});
  await button("网络与代理").click();
  const mode=page.getByLabel("连接模式");
  await mode.selectOption("custom");
  await page.getByRole("combobox",{name:"认证",exact:true}).selectOption("ntlm");
  const password=page.getByLabel("代理密码",{exact:true});
  await password.fill("fixture-only");
  await mode.selectOption("direct");
  assert.equal(await password.count(),0);
  await mode.selectOption("custom");
  assert.equal(await password.inputValue(),"");
  await button("智能体").click();
  await button("填入长任务预设").click();
  assert(Number(await page.getByLabel("每个执行段的模型步数").inputValue())>=100);
  assert.equal(await page.getByLabel("工具调用上限",{exact:true}).inputValue(),"512");
  await button("MCP 工具").click();
  const advanced=page.locator(".mcp-advanced");
  assert.equal(await advanced.evaluate(el=>el.open),false);
  await advanced.locator("summary").click();
  await advanced.locator("textarea").first().waitFor();
  assert.equal(await page.getByLabel("授权启动该服务",{exact:true}).isChecked(),false);
  await button("提示词规则").click();
  const rules=page.locator(".settings-rule-card textarea");
  await rules.fill("global draft");
  await button("当前工程").click();
  assert.notEqual(await rules.inputValue(),"global draft");
  await button("全局").click();
  assert.equal(await rules.inputValue(),"global draft");
  checks.push("Chinese proxy, agent preset, MCP authorization and independent rule drafts");
  await page.getByRole("button", {name:"模型与连接", exact:true}).click();
  await page.getByLabel("Model connection", {exact:true}).waitFor();
  const profileIds = {};
  for (const [kind, name, models] of [["ollama","Company Ollama",["task-planner","task-executor"]],["openai_compatible","Company API",["api-reviewer","api-escalation"]]]) {
    await page.getByRole("button", {name:"添加连接", exact:true}).click();
    await page.getByLabel("Connection name", {exact:true}).fill(name);
    await page.getByLabel("Connection provider type", {exact:true}).selectOption(kind);
    await page.getByLabel("Connection base URL", {exact:true}).fill(`http://127.0.0.1:${provider.address().port}${kind === "ollama" ? "" : "/v1"}`);
    if (kind === "openai_compatible") {
      await page.getByLabel("Connection API key", {exact:true}).fill("mock-only-not-a-real-key");
      await page.getByRole("button", {name:"保存连接密钥", exact:true}).click();
      await page.getByText(/连接密钥已更新/).waitFor();
    }
    for (const model of models) {
      await page.getByRole("button", {name:"手动添加模型", exact:true}).click();
      await page.getByLabel("Profile model ID", {exact:true}).fill(model);
      await page.getByLabel("Profile display name", {exact:true}).fill(model);
      await page.getByLabel("Profile context window", {exact:true}).fill("65536");
      // This synthetic API emits <200 tokens. Keep the 30k budget test intact
      // without reserving an unrelated 8192-token response for tiny fixtures.
      if(model==='api-reviewer')await page.getByLabel('Profile output limit',{exact:true}).fill('1024');
      profileIds[model] = await page.getByLabel("Edit model profile", {exact:true}).inputValue();
    }
  }
  const roleChoices = {planner:"task-planner",executor:"task-executor",reviewer:"api-reviewer",escalation:"api-escalation"};
  await page.getByLabel('Profile output limit',{exact:true}).fill('1024');
  await page.getByRole('button',{name:'使用编程输出预设',exact:true}).click();
  assert.equal(await page.getByLabel('Profile output limit',{exact:true}).inputValue(),'8192');
  await page.getByLabel('Profile output limit',{exact:true}).fill('16384');
  await page.getByRole('button',{name:'使用编程输出预设',exact:true}).click();
  assert.equal(await page.getByLabel('Profile output limit',{exact:true}).inputValue(),'16384');
  const beforeInvalidLimit = modelRequests.length;
  await page.getByLabel('Profile output limit',{exact:true}).fill('0');
  await page.getByRole('button',{name:'保存模型配置',exact:true}).click();
  await page.getByText(/单次输出上限必须是 64–131072 的整数/).waitFor();
  assert.equal(modelRequests.length, beforeInvalidLimit);
  await page.getByLabel('Profile output limit',{exact:true}).fill('8192');
  await page.getByRole("button",{name:"默认用途",exact:true}).click();
  for (const [role,name] of Object.entries(roleChoices)) await page.getByLabel(role + " profile", {exact:true}).selectOption(profileIds[name]);
  await page.getByRole("button",{name:"策略与预算",exact:true}).click();
  await page.getByLabel("Default api_calls",{exact:true}).fill("3");
  await page.getByLabel("Default api_tokens",{exact:true}).fill("30000");
  const beforeLongBudget = modelRequests.length;
  await page.getByRole("button",{name:"填入长任务预算",exact:true}).click();
  assert.equal(await page.getByLabel("Default api_calls",{exact:true}).inputValue(),"200");
  assert.equal(await page.getByLabel("Default api_tokens",{exact:true}).inputValue(),"10000000");
  assert.equal(await page.getByLabel("Default global_api_tokens",{exact:true}).inputValue(),"100000000");
  assert.equal(modelRequests.length,beforeLongBudget,"Editing budget must not send model requests");
  await page.getByRole("button", {name:"保存模型配置", exact:true}).click();
  await page.getByText(/^模型配置已保存，(?:API连接验证完成；运行任务快照不变。|运行任务快照不变；未自动探测本地服务。)$/).waitFor();
  await page.getByRole("button",{name:"连接与模型",exact:true}).click();
  await page.getByRole("button", {name:"获取模型列表", exact:true}).click();
  await page.getByRole("button", {name:"添加模型 · smoke-coder", exact:true}).waitFor();
  await screenshot("desktop-mixed-provider-settings.png");
  const persistedRouting = await page.evaluate(async () => (await window.localAgent.taskRequest("", "task.catalog.get")).payload);
  assert.equal(persistedRouting.catalog.profiles.find(p=>p.model_id==='api-escalation').max_output_tokens,8192);
  assert.equal(persistedRouting.catalog.profiles.find(p=>p.model_id==='task-executor').max_output_tokens,null);
  checks.push("Model Settings rejects invalid numeric output limits and saves Ollama blank as null");
  assert.equal(new Set(Object.values(persistedRouting.config.roles).map(p => p.model_profile_id)).size, 4);
  assert.equal(persistedRouting.config.budget.api_tokens,10000000);
  checks.push("Actual Settings long-task preset saves large budgets without changing role bindings or sending model requests");
  checks.push("Settings creates local/API connections, four model profiles, distinct role bindings and protected key");
  await page.getByRole("button",{name:"连接诊断",exact:true}).click();
  const beforeDiagnosis = modelRequests.length;
  await page.getByRole("button", {name:"测试视觉", exact:true}).click();
  await page.getByText(/配置 通过 · 连接 未测试/).waitFor();
  assert.equal(modelRequests.length,beforeDiagnosis,"Offline diagnosis must not send model requests");
  await page.getByLabel("Enable Live Test", {exact:true}).check();
  await page.getByRole("button", {name:"测试视觉", exact:true}).click();
  await page.getByText(/配置 通过 · 连接 通过 · 文本 通过 · 视觉 失败 · 工具 通过/).waitFor();
  assert.equal(modelRequests.length-beforeDiagnosis,3);
  assert((await page.locator('[aria-label="Model connection diagnostics"] pre').innerText()).includes("CAPABILITY_ASSERTION_FAILED"));
  await page.getByLabel("Enable Live Test", {exact:true}).uncheck();
  checks.push("M4 Settings diagnostics: offline zero requests, explicit local Live Test sends real JPEG, HTTP200 wrong-image assertion FAIL, text/native functions PASS, exactly three requests");
  page = await restart();
  await toggleSettings(page);
  await page.getByRole("button", {name:"模型与连接", exact:true}).click();
  assert.equal(await page.getByLabel("Default api_tokens",{exact:true}).inputValue(),"10000000");
  await page.getByRole("button",{name:"默认用途",exact:true}).click();
  for (const [role,name] of Object.entries(roleChoices)) {
    await page.getByLabel(role + " profile", {exact:true}).waitFor();
    assert.equal(await page.getByLabel(role + " profile", {exact:true}).inputValue(), profileIds[name]);
  }
  await page.getByRole("button",{name:"连接与模型",exact:true}).click();
  await page.getByLabel("Model connection", {exact:true}).selectOption({label:"Company API · 兼容 API"});
  protectedCredentialSeen = false;
  await page.getByRole("button",{name:"连接与模型",exact:true}).click();
  await page.getByRole("button", {name:"获取模型列表", exact:true}).click();
  await page.getByRole("button", {name:"添加模型 · smoke-coder", exact:true}).waitFor();
  const keyStorage = await page.evaluate(async () => (await window.localAgent.taskRequest("", "task.credential.status")).payload.mode);
  if (keyStorage === "os_protected") {
    assert(protectedCredentialSeen, "Restart lost the protected per-connection key");
    assert(!fs.readFileSync(path.join(data,"desktop","model-secrets.json"),"utf8").includes("mock-only-not-a-real-key"));
  } else skipped.push("OS protected model credentials unavailable; key is session-only as shown in Settings");
  checks.push("Restart restores four distinct role bindings; protected credential reaches the selected API connection");
  await toggleSettings(page);
  return {page, profileIds};
}

async function main() {
  await new Promise(resolve => provider.listen(0, "127.0.0.1", resolve));
  const env = {...process.env, ELECTRON_RUN_AS_NODE: undefined, LCA_HEADLESS_SMOKE: process.platform === "win32" ? "0" : "1",
    LCA_DATA_DIR: path.join(data, "agent"), LCA_DESKTOP_DATA_DIR: path.join(data, "desktop"),
    LCA_OLLAMA_URL: `http://127.0.0.1:${provider.address().port}`, LCA_OLLAMA_MODEL: "task-executor",
    LCA_PROVIDER: "openai_compatible", LCA_OPENAI_BASE_URL: `http://127.0.0.1:${provider.address().port}/v1`,
    LCA_OPENAI_MODEL: "smoke-coder", LCA_OPENAI_API_KEY: "", LCA_CONTEXT_RESERVED_OUTPUT_TOKENS: "1024"};
  let application;
  const screenshot = async filename => {
    const page = application.windows()[0];
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await page.evaluate(() => Promise.race([
      Promise.all(document.getAnimations().filter(a => a.effect?.getTiming().iterations !== Infinity).map(a => a.finished.catch(() => {}))),
      new Promise(resolve => setTimeout(resolve, 1000))
    ]));
    const base64 = await application.evaluate(async ({BrowserWindow}) => {
      const timeout = new Promise((_, reject) => setTimeout(() => reject(new Error("Desktop capture timed out")), 8000));
      return await Promise.race([timeout, (async () => {
      const image = await BrowserWindow.getAllWindows()[0].webContents.capturePage(undefined, {stayHidden: true, stayAwake: true});
      return image.toPNG().toString("base64");
      })()]);
    });
    const bytes = Buffer.from(base64, "base64");
    assert(bytes.length > 1000, "Empty desktop capture");
    fs.writeFileSync(path.join(reportDir, filename), bytes);
  };
  const launch = async () => {
    application = await _electron.launch({executablePath: process.env.LCA_SMOKE_EXECUTABLE || require("../../desktop/node_modules/electron"), args: [...(process.env.LCA_SMOKE_EXECUTABLE ? [] : [path.join(root, "desktop")]), "--disable-gpu", "--disable-renderer-backgrounding", "--disable-backgrounding-occluded-windows"], cwd: root, env, timeout: 30000});
    const page = await application.firstWindow();
    page.setDefaultTimeout(20000);
    page.on("pageerror", error => errors.push(String(error)));
    const deadline = Date.now() + 30000;
    let ready = false;
    while (Date.now() < deadline) {
      const status = await page.evaluate(() => window.localAgent.getAgentStatus());
      if (status.state === "ready") { ready = true; break; }
      if (status.state === "error") throw new Error(status.error);
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert(ready, "Agent did not connect within 30 seconds");
    return page;
  };
  const restart = async () => {
    await application.close();
    return launch();
  };
  try {
    let page = await launch();
    await application.evaluate(({dialog}, {folder,parent}) => {
      dialog.showOpenDialog = async options => ({canceled:false, filePaths:[options.title === "Choose project location" ? parent : folder]});
    }, {folder:project, parent:data});
    await page.evaluate(() => window.localAgent.openProject("smoke-coder"));
    await page.locator(".composer textarea").waitFor({state: "visible"});
    await page.waitForFunction(() => !document.querySelector(".composer textarea").disabled);
    checks.push("Renderer connects to isolated Python Agent and opens project");
    if(productUi){
      assert.equal(await page.locator(".welcome-status-grid,.welcome-card .settings-update-card").count(),0);
      assert.equal(await page.locator(".composer").getByText("电脑操作",{exact:true}).count(),0);
      const button=name=>page.getByRole("button",{name,exact:true});
      await button("终端").click();
      const ready=()=>page.waitForFunction(()=>document.querySelector(".terminal-session:not([hidden]) .xterm-rows")?.textContent.trim());
      await ready();
      const checkTerminal=async file=>{
        const marker=path.join(project,file);
        await page.keyboard.type(process.platform==="win32"?"Set-Content -LiteralPath "+file+" -Value $PID":"echo $$ > "+file);
        await page.keyboard.press("Enter");
        await expectFile(marker);
        const pid=Number(fs.readFileSync(marker,"utf8").trim());
        assert(pid>0);
        process.kill(pid,0);
        fs.unlinkSync(marker);
        return pid;
      };
      async function expectFile(filename){
        for(let i=0;i<100;i++){
          if(fs.existsSync(filename)&&fs.statSync(filename).size)return;
          await new Promise(done=>setTimeout(done,100));
        }
        assert.fail("Terminal did not write the project marker");
      }
      const first=await checkTerminal("terminal-one.txt");
      await button("新建终端").click();
      await ready();
      const second=await checkTerminal("terminal-two.txt");
      assert.notEqual(first,second);
      await button("终端 1").click();
      await button("隐藏终端").click();
      await button("终端").click();
      assert.equal(await checkTerminal("terminal-restored.txt"),first);
      await button("关闭终端 1").click();
      await button("关闭终端 2").click();
      for(const pid of [first,second]){
        for(let i=0;i<100;i++){
          try{process.kill(pid,0);}catch(error){if(error.code==="ESRCH")break;throw error;}
          await new Promise(done=>setTimeout(done,100));
        }
        assert.throws(()=>process.kill(pid,0),{code:"ESRCH"});
      }
      checks.push("Interactive terminals in project: distinct shells, hidden tab persisted, both shell processes exited");
    }
    let draftSession = await page.evaluate(() => window.localAgent.getProject());
    assert.equal(draftSession.payload.threads.length, 0);
    assert.equal(draftSession.payload.active_thread, null);
    for (let i=0;i<3;i++) await page.getByRole("button",{name:"New chat in calculator-project",exact:true}).click();
    await page.locator(".composer textarea").fill("Draft waiting for first send");
    draftSession = await page.evaluate(() => window.localAgent.getProject());
    assert.equal(draftSession.payload.threads.length, 0);
    await page.locator(".composer textarea").press("Enter");
    await page.locator(".execution-summary").waitFor();
    await page.locator(".send-button").waitFor({state:"visible"});
    draftSession = await page.evaluate(() => window.localAgent.getProject());
    assert.equal(draftSession.payload.threads.length, 1);
    assert.equal(draftSession.payload.active_thread.title, "Draft waiting for first send");
    checks.push("Compose icon opens only an in-memory draft; repeated clicks and typing create zero rows, first send creates one named conversation");

    assert.equal(await page.locator(".composer textarea").evaluate(e => getComputedStyle(e).fontSize), "16px");
    assert.equal(await page.locator(".project-tree-name").first().evaluate(e => getComputedStyle(e).fontSize), "14px");
    assert.equal(await page.getByRole("button",{name:"设置",exact:true}).evaluate(e => getComputedStyle(e).fontSize), "14px");
    checks.push("Readable shared typography: 16px composer, 14px sidebar and controls");
    assert.equal(await page.locator(".sidebar-actions").count(), 0);
    assert.equal(await page.locator(".sidebar-footer .status-dot").count(), 0);
    assert.equal(await page.locator(".provider-pill").count(), 0);
    assert.equal(await page.locator(".topbar").evaluate(e => e.getBoundingClientRect().height), 44);
    assert.equal(await page.locator(".workspace").evaluate(e => getComputedStyle(e).backgroundColor), "rgb(24, 24, 24)");
    assert.equal(await page.locator(".sidebar").evaluate(e => getComputedStyle(e).backgroundColor), "rgb(25, 28, 29)");
    if (process.platform === "win32") assert.equal(await application.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()[0].isMenuBarVisible()), false);
    await page.locator(".projects-heading").getByRole("button",{name:"添加工程",exact:true}).click();
    await page.getByRole("menuitem",{name:"打开已有目录",exact:true}).waitFor();
    await screenshot("desktop-project-menu.png");
    await page.keyboard.press("ArrowDown");
    assert.equal(await page.evaluate(() => document.activeElement.textContent), "新建工程");
    await page.keyboard.press("Escape");
    assert.equal(await page.getByRole("menu").count(), 0);
    assert.equal(await page.evaluate(() => document.activeElement.getAttribute("aria-label")), "添加工程");
    await page.locator(".projects-heading").getByRole("button",{name:"添加工程",exact:true}).click();
    await page.locator(".composer textarea").click();
    assert.equal(await page.getByRole("menu").count(), 0);
    checks.push("Unified dark palette, single 44px native header, project menu keyboard/outside dismissal, no connection/provider badges");
    assert.equal(await page.locator(".workspace > .topbar").count(), 0);
    assert.equal(await page.locator(".topbar").count(), 1);
    assert.deepEqual(await page.locator(".topbar button").evaluateAll(nodes => nodes.map(e => e.getAttribute("aria-label"))),
      ["Go back","Go forward","Toggle sidebar","引擎","文件","编辑","视图","帮助"]);
    assert.equal(await page.locator(".topbar .chat-header-actions, .topbar .chat-header-title").count(), 0);
    assert.equal(await page.locator(".workspace > .chat-header").count(), 1);
    assert(await page.locator(".chat-header").evaluate(e => Math.abs(e.getBoundingClientRect().top - document.querySelector(".topbar").getBoundingClientRect().bottom) <= 1));
    assert.equal(await page.locator(".chat-header-actions").getByRole("button",{name:"打开",exact:true}).count(), 1);
    const beforeNavigation = modelRequests.length;
    await page.getByRole("button",{name:"项目操作：calculator-project",exact:true}).click();
    await page.getByRole("menuitem",{name:"新建会话",exact:true}).click();
    await page.locator(".composer textarea").fill("Unsent navigation draft");
    await page.getByRole("button",{name:"Go back",exact:true}).click();
    await page.locator(".thread-item.active").waitFor();
    await page.getByRole("button",{name:"Go forward",exact:true}).click();
    await page.waitForFunction(() => document.querySelector(".composer textarea").value === "Unsent navigation draft" && !document.querySelector(".thread-item.active"));
    await page.getByRole("button",{name:"Go back",exact:true}).click();
    await page.locator(".thread-item.active").waitFor();
    assert.equal(modelRequests.length,beforeNavigation);
    assert.equal((await page.evaluate(() => window.localAgent.getProject())).payload.threads.length,1);
    await page.getByRole("button",{name:"Toggle sidebar",exact:true}).click();
    assert.equal(await page.locator(".sidebar").isVisible(),false);
    assert(await page.locator(".workspace").evaluate(e => e.getBoundingClientRect().left <= 7));
    assert.equal(await page.locator(".composer textarea").isEnabled(),true);
    await screenshot("desktop-window-toolbar-collapsed.png");
    await page.getByRole("button",{name:"Toggle sidebar",exact:true}).click();
    assert.equal(await page.locator(".sidebar").isVisible(),true);
    checks.push("Window row contains only Back/Forward, sidebar toggle and application menus; chat actions live below, navigation restores draft without model calls or extra threads");
    assert.equal(await page.locator(".topbar").evaluate(e => getComputedStyle(e).backgroundColor), "rgb(26, 34, 37)");
    const appMenus = page.getByRole("menubar",{name:"Application menu"});
    assert.deepEqual(await appMenus.getByRole("menuitem").allTextContents(), ["引擎","文件","编辑","视图","帮助"]);
    await appMenus.getByRole("menuitem",{name:"文件",exact:true}).click();
    await page.getByRole("menuitem",{name:"新建项目…",exact:true}).waitFor();
    await page.keyboard.press("Escape");
    await page.locator(".composer textarea").fill("Native edit menu selection");
    await appMenus.getByRole("menuitem",{name:"编辑",exact:true}).click();
    await page.getByRole("menuitem",{name:"全选",exact:true}).click();
    await page.waitForFunction(() => {
      const e = document.querySelector(".composer textarea");
      return document.activeElement === e && e.selectionStart === 0 && e.selectionEnd === e.value.length;
    });
    await page.locator(".composer textarea").fill("");
    await appMenus.getByRole("menuitem",{name:"视图",exact:true}).click();
    await page.getByRole("menuitem",{name:"浅色模式",exact:true}).click();
    await page.waitForFunction(() => document.documentElement.dataset.theme === "light");
    assert.equal(await page.locator(".topbar").evaluate(e => getComputedStyle(e).backgroundColor), "rgb(249, 249, 249)");
    assert.equal(await page.locator(".sidebar").evaluate(e => getComputedStyle(e).backgroundColor), "rgb(249, 249, 249)");
    assert.equal(await page.locator(".composer").evaluate(e => getComputedStyle(e).backgroundColor), "rgb(255, 255, 255)");
    assert.equal(await page.locator(".composer textarea").evaluate(e => getComputedStyle(e).color), "rgb(23, 23, 23)");
    await page.locator(".thread-item").first().hover();
    await page.waitForFunction(() => getComputedStyle(document.querySelector(".thread-item")).backgroundColor === "rgb(238, 238, 238)");
    assert.equal(await page.locator(".welcome-card h1, .message.agent h3").first().evaluate(e => getComputedStyle(e).color), "rgb(23, 23, 23)");
    assert(await page.locator(".composer").evaluate(e => e.getBoundingClientRect().bottom <= innerHeight), "Composer must fit the frame after moving the title bar");
    await screenshot("desktop-reference-light.png");
    await appMenus.getByRole("menuitem",{name:"视图",exact:true}).click();
    await page.getByRole("menuitem",{name:"深色模式",exact:true}).click();
    await page.waitForFunction(() => document.documentElement.dataset.theme === "dark");
    await page.locator(".thread-item").first().hover();
    await page.waitForFunction(() => getComputedStyle(document.querySelector(".thread-item")).backgroundColor === "rgb(44, 46, 46)");
    await screenshot("desktop-reference-dark.png");
    checks.push("Reference-derived neutral chrome/near-white sidebar, #181818 dark canvas, one File/Edit/View/Help row, native Select All restores editor focus");
    await toggleSettings(page);
    await page.getByRole("button",{name:"常规",exact:true}).click();
    await screenshot("desktop-settings-reference-dark.png");
    assert.equal(await page.locator(".sidebar").isVisible(), false);
    await appMenus.getByRole("menuitem",{name:"视图",exact:true}).click();
    await page.getByRole("menuitem",{name:"浅色模式",exact:true}).click();
    await page.waitForFunction(() => document.documentElement.dataset.theme === "light");
    await screenshot("desktop-settings-reference-light.png");
    assert.equal(await page.locator(".settings-content").evaluate(e => getComputedStyle(e).color), "rgb(23, 23, 23)");
    assert.equal(await page.locator(".settings-nav").evaluate(e => getComputedStyle(e).backgroundColor), "rgb(249, 249, 249)");
    await page.getByRole('button',{name:'智能体',exact:true}).click();
    assert.equal(await page.locator(".settings-footer").evaluate(e => getComputedStyle(e).backgroundColor), "rgb(255, 255, 255)");
    await page.getByRole('button',{name:'关于',exact:true}).click();
    await page.locator(".about-update-status strong").filter({hasText:"尚未检查"}).waitFor();
    await page.getByRole("button",{name:"检查更新",exact:true}).waitFor();
    const updateState=state=>application.evaluate(({BrowserWindow},state)=>{
      BrowserWindow.getAllWindows()[0].webContents.send("update:state",{state,version:"99.0.0",current_version:"2.6.0"});
    },state);
    await updateState("AVAILABLE");
    await page.getByRole('button',{name:'下载更新',exact:true}).waitFor();
    const installer=page.getByRole("button",{name:"打开安装包",exact:true});
    assert.equal(await installer.count(),0);
    await updateState("VERIFYING");
    await page.getByText("正在校验 SHA256",{exact:true}).waitFor();
    assert.equal(await installer.count(),0);
    await updateState("READY_TO_INSTALL");
    await installer.waitFor();
    assert.equal(await installer.isEnabled(),true);
    assert.equal(await page.locator(".about-update").evaluate(e => getComputedStyle(e).backgroundColor), "rgb(255, 255, 255)");
    await page.getByRole("button",{name:"常规",exact:true}).click();
    assert.equal(await page.locator(".settings-secondary").first().evaluate(e => getComputedStyle(e).backgroundColor), "rgb(255, 255, 255)");
    await toggleSettings(page);
    await appMenus.getByRole("menuitem",{name:"视图",exact:true}).click();
    await page.getByRole("menuitem",{name:"深色模式",exact:true}).click();
    await page.waitForFunction(() => document.documentElement.dataset.theme === "dark");
    checks.push("Dedicated Settings view uses the reference palette without a second project sidebar; editor stays inside viewport");
    const originalOpenPath = await application.evaluate(({shell}) => {
      globalThis.smokeOpenPath = shell.openPath;
      globalThis.smokeOpenWait = new Promise(resolve => {globalThis.smokeOpenResolve = resolve;});
      shell.openPath = async folder => {globalThis.smokeOpenResolve(folder); return "";};
      return true;
    });
    try {
      await page.getByRole("button",{name:"打开",exact:true}).click();
      await page.getByRole("menuitem",{name:process.platform === "win32" ? "在文件资源管理器中打开" : "在文件管理器中打开",exact:true}).click();
      await page.waitForFunction(() => !document.querySelector('[role="menu"]'));
      const opened = await application.evaluate(() => globalThis.smokeOpenWait);
      assert.equal(fs.realpathSync.native(opened), fs.realpathSync.native(project));
    } finally {
      if (originalOpenPath) await application.evaluate(({shell}) => {shell.openPath = globalThis.smokeOpenPath;});
    }
    checks.push("Header Open menu resolves only the active backend project; file manager launch mocked");
    if (!productUi) {
    const beforeProtocolRecovery = modelRequests.length;
    await page.locator(".composer textarea").fill("invalid-json-smoke");
    await page.locator(".composer textarea").press("Enter");
    await page.waitForFunction(() => [...document.querySelectorAll(".message.agent")].some(e => e.textContent.includes("RECOVERED_VALID_JSON")) && !document.querySelector(".stop-button"));
    assert(!(await page.locator(".message.agent").allTextContents()).some(text => text.includes("DISCARD_PARTIAL")));
    assert(!fs.existsSync(path.join(project,"must-not-exist.py")));
    assert.equal(modelRequests.length,beforeProtocolRecovery+2);
    checks.push("Actual HTTP malformed tool batch executes no file write, same-model retry is visible, discarded Unicode partial output is removed and final chat recovers");
    }

    if (process.platform === "win32") {
      const captureTitle="LCA M4 controlled Electron capture";
      const beforeCaptureBounds=await application.evaluate(({BrowserWindow,screen},title)=>{const w=BrowserWindow.getAllWindows()[0];const bounds=w.getBounds();const min=w.getMinimumSize();const area=screen.getPrimaryDisplay().workArea;w.setMinimumSize(0,0);w.setTitle(title);w.setBounds({x:area.x+20,y:area.y+20,width:Math.min(1000,area.width-40),height:Math.min(650,area.height-40)});w.setAlwaysOnTop(true);w.show();w.focus();return {bounds,min};},captureTitle);
      const captured=JSON.parse(execFileSync("uv",["run","python","scripts/validation/desktop_window_probe.py","--title",captureTitle,"--authorized","--focus","--report","m4-electron-window.json"],{cwd:root,env:{...process.env,LCA_DATA_DIR:path.join(data,"agent")},encoding:"utf8",timeout:45000}).trim());
      assert(captured.real_windows_api && captured.raw_capture_valid);
      assert(captured.width>0 && captured.height>0);
      assert(["PrintWindow_client","foreground_visible_client"].includes(captured.capture_method));
      const preview=await page.evaluate(p=>window.localAgent.previewScreenshot(p),captured.path);
      assert(preview.startsWith("data:image/png;base64,"));
      await application.evaluate(({BrowserWindow},{bounds,min})=>{const w=BrowserWindow.getAllWindows()[0];w.setAlwaysOnTop(false);w.setBounds(bounds);w.setMinimumSize(...min);},beforeCaptureBounds);
      checks.push("Real Electron HWND/UIA screenshot through product Windows capture with valid dimensions, privacy masking and method diagnostics");
    }
    await page.locator(".projects-heading").getByRole("button", {name:"添加工程",exact:true}).click();
    await page.getByRole("menuitem", {name:"新建工程",exact:true}).click();
    let projectDialog = page.getByRole("dialog",{name:"新建工程",exact:true});
    await projectDialog.waitFor();
    await page.getByLabel("Project name",{exact:true}).fill("do-not-create");
    await page.getByLabel("Project name",{exact:true}).press("Escape");
    await projectDialog.waitFor({state:"hidden"});
    assert(!fs.existsSync(path.join(data,"do-not-create")));
    await page.locator(".projects-heading").getByRole("button", {name:"添加工程",exact:true}).click();
    await page.getByRole("menuitem", {name:"新建工程",exact:true}).click();
    projectDialog = page.getByRole("dialog",{name:"新建工程",exact:true});
    await page.getByLabel("Project name",{exact:true}).fill("calculator-project");
    await projectDialog.getByRole("button",{name:"选择…",exact:true}).click();
    await page.getByLabel("Project location",{exact:true}).waitFor();
    await page.waitForFunction(parent => document.querySelector('[aria-label="Project location"]').value === parent, data);
    await projectDialog.getByRole("button",{name:"创建工程",exact:true}).click();
    await projectDialog.getByRole("alert").waitFor();
    assert((await projectDialog.getByRole("alert").innerText()).includes("already exists"));
    assert(fs.readFileSync(path.join(project,"calculator.py"),"utf8").includes("a - b"));
    await page.getByLabel("Project name",{exact:true}).fill("ui-created-project");
    const projectBounds = await projectDialog.boundingBox();
    const viewport = await page.evaluate(() => ({width:innerWidth,height:innerHeight}));
    assert(Math.abs(projectBounds.x + projectBounds.width/2 - viewport.width/2) < 3);
    assert(Math.abs(projectBounds.y + projectBounds.height/2 - viewport.height/2) < 3);
    await screenshot("desktop-v041-new-project.png");
    await projectDialog.getByRole("button",{name:"创建工程",exact:true}).click();
    await projectDialog.waitFor({state:"hidden"});
    await page.locator(".project-tree-name").filter({hasText:"ui-created-project"}).waitFor();
    await page.waitForFunction(() => document.querySelector(".project-tree-name")?.textContent === "ui-created-project");
    checks.push("Newly updated project sorts ahead of alphabetically earlier calculator-project");
    assert(fs.existsSync(path.join(data,"ui-created-project",".git")));
    const newSession = await page.evaluate(() => window.localAgent.getProject());
    assert.equal(fs.realpathSync.native(newSession.payload.project.path), fs.realpathSync.native(path.join(data,"ui-created-project")));
    await page.locator(".projects-heading").getByRole("button", {name:"添加工程",exact:true}).click();
    await page.getByRole("menuitem", {name:"打开已有目录",exact:true}).click();
    checks.push("Centered New project dialog: cancellation, location picker, collision protection, Git init and registry open");
    if (productUi) {
      ({page} = await checkProductSettings(page, restart, screenshot));
      writeSuccess();
      return;
    }

    // Reproduce a persisted API model in a thread after switching chat to Ollama.
    // Startup shows the valid local default, but used to send the old API name.
    const previousSettings = await page.evaluate(async () => {
      const settings = {...(await window.localAgent.getSettings()).event.payload};
      delete settings.api_key_configured;
      const session = await window.localAgent.getProject();
      await window.localAgent.selectModel(session.payload.active_thread.id, "DeepSeek-V4-Flash-SaaS");
      await window.localAgent.applySettings({...settings,provider:"ollama",ollama_model:"gpt-oss:20b"});
      return settings;
    });
    await application.close();
    page = await launch();
    // A restored Thread must not silently switch connections. Explicitly select
    // the migrated local profile, then verify the actual HTTP model and persistence.
    await page.getByLabel("Chat model",{exact:true}).selectOption({label:"gpt-oss:20b"});
    const localChatProfile = await page.getByLabel("Chat model",{exact:true}).inputValue();
    assert(localChatProfile.startsWith("profile:"));
    const requestsBeforeChat = modelRequests.length;
    await page.locator(".composer textarea").fill("Check explicitly selected local chat profile");
    await page.locator(".composer textarea").press("Enter");
    await page.locator(".execution-summary").waitFor();
    await page.locator(".send-button").waitFor({state:"visible"});
    assert.deepEqual(modelRequests.slice(requestsBeforeChat), [{url:"/api/chat",model:"gpt-oss:20b"}]);
    assert.equal((await page.evaluate(() => window.localAgent.getProject())).payload.active_thread.active_model,localChatProfile);
    await application.close();
    page = await launch();
    await page.waitForFunction(value => document.querySelector('.model-select')?.value === value,localChatProfile);
    await page.evaluate(settings => window.localAgent.applySettings(settings),previousSettings);
    await application.close();
    page = await launch();
    await page.waitForFunction(value => document.querySelector('.model-select')?.value === value,localChatProfile);
    checks.push("Explicit Profile routes the actual local HTTP model and persists across restart and legacy Provider changes without fallback");
    await page.evaluate(async value => {
      const loaded=(await window.localAgent.taskRequest("","task.catalog.get")).payload;
      loaded.catalog.profiles=loaded.catalog.profiles.filter(p=>"profile:"+p.model_profile_id!==value);
      await window.localAgent.taskRequest("","task.catalog.update",{catalog:loaded.catalog,config:loaded.config});
    },localChatProfile);
    await application.close();page=await launch();
    await page.waitForFunction(value => document.querySelector('.model-select')?.value === value,localChatProfile);
    assert((await page.getByLabel("Chat model",{exact:true}).locator("option:checked").innerText()).includes("不可用"));
    assert(await page.locator(".send-button").isDisabled());
    await page.getByLabel("Chat model",{exact:true}).selectOption({label:"smoke-coder"});
    await page.waitForFunction(() => !document.querySelector('.composer textarea').disabled);
    checks.push("Removed historical Profile is shown explicitly and blocks Send until a valid saved profile is selected");

    const hostPython = path.join(root, ".venv", process.platform === "win32" ? "Scripts/python.exe" : "bin/python");
    const fixture = path.join(root, "tests", "fixtures", "mcp_test_server.py");
    const listener = net.createServer();
    await new Promise(resolve => listener.listen(0, "127.0.0.1", resolve));
    const mcpPort = listener.address().port;
    await new Promise(resolve => listener.close(resolve));
    mcpProcess = spawn(hostPython, [fixture, "--http", "--port", String(mcpPort)], {stdio: "ignore", windowsHide: true});
    const portReady = async () => new Promise(resolve => {
      const socket = net.connect(mcpPort, "127.0.0.1");
      socket.on("connect", () => { socket.destroy(); resolve(true); });
      socket.on("error", () => { socket.destroy(); resolve(false); });
    });
    const mcpDeadline = Date.now() + 15000;
    while (!await portReady()) {
      assert(Date.now() < mcpDeadline && mcpProcess.exitCode === null, "MCP HTTP fixture did not start");
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    await page.evaluate(async ({hostPython, fixture, mcpPort}) => {
      await window.localAgent.upsertMcpServer({name: "smoke_stdio", transport: "stdio", command: hostPython, args: [fixture], enabled: true, trusted: true});
      const configured = await window.localAgent.upsertMcpServer({name: "smoke_http", transport: "streamable_http", url: `http://127.0.0.1:${mcpPort}/mcp`, enabled: true, trusted: true});
      if (configured.event.payload.connected_count !== 2) throw new Error("Both MCP transports must connect");
    }, {hostPython, fixture, mcpPort});
    for (const prompt of ["read-real-fixture", "mcp-smoke-stdio", "mcp-smoke-http"]) {
      const prior = await page.locator(".execution-summary").count();
      await page.locator(".composer textarea").fill(prompt);
      await page.locator(".composer textarea").press("Enter");
      await page.waitForFunction(count => document.querySelectorAll(".execution-summary").length > count, prior);
      await page.locator(".send-button").waitFor();
      assert(await page.locator(".tool-toggle").last().innerText().then(text => text.includes("Completed")), "Tool did not complete");
    }
    checks.push("Real file read and MCP stdio/HTTP calls through the Agent loop");

    const settingsResult = await checkProductSettings(page, restart, screenshot);
    page = settingsResult.page;
    const {profileIds} = settingsResult;
    const initialChatProfile=await page.getByLabel("Chat model",{exact:true}).inputValue();
    await page.getByRole("button",{name:"搜索模型",exact:true}).click();
    await page.getByLabel("Search chat models",{exact:true}).fill("api-escalation");
    await page.getByLabel("Chat model",{exact:true}).selectOption("profile:"+profileIds["api-escalation"]);
    const priorProfileCalls=modelRequests.length;
    const priorProfileTurns=await page.locator('.execution-summary').count();
    await page.locator('.composer textarea').fill('Confirm independent saved API Chat profile');
    await page.locator('.composer textarea').press('Enter');
    await page.waitForFunction(count=>document.querySelectorAll('.execution-summary').length>count,priorProfileTurns);
    assert.equal(modelRequests[priorProfileCalls].model,'api-escalation');
    await page.getByLabel("Search chat models",{exact:true}).fill("");
    await page.getByLabel("Chat model",{exact:true}).selectOption(initialChatProfile);
    checks.push("Searchable connection-grouped Chat Profile routes selected API independently of Task Executor");

    await page.evaluate(async () => {
      const session = await window.localAgent.getProject();
      const thread = session.payload.active_thread.id;
      const loaded = await window.localAgent.taskRequest(thread, "task.settings.get");
      const config = loaded.payload.config;
      config.budget.api_calls = 0;
      config.verification_commands = ["uv run --no-project python -m unittest discover -s tests -v", "git diff --check"];
      // Use the local Executor also as Reviewer for the zero-API success scenario.
      config.roles.reviewer.model_profile_id = config.roles.executor.model_profile_id;
      await window.localAgent.taskRequest(thread, "task.settings.update", {config});
    });
    await page.getByRole("button", {name:"Task", exact:true}).click();
    await page.getByLabel("任务策略", {exact:true}).selectOption("local-first");
    await page.getByLabel("Autonomous task goal").fill("Fix calculator in an isolated task worktree");
    await page.getByRole("button", {name:"启动自主任务", exact:true}).click();
    await page.getByRole("button", {name:"允许一次", exact:true}).click();
    await page.locator('[data-task-status="awaiting_approval"]').waitFor({timeout:60000});
    const timeline=page.locator('summary').filter({hasText:/^Task timeline/}).first();
    await timeline.click();
    await page.getByText('独立验证 #1: PASS',{exact:false}).waitFor();
    assert.equal(await page.locator('.composer textarea').isEnabled(),true);
    checks.push("Task timeline shows persisted independent verification and state transitions while Composer remains usable");
    await page.locator(".send-button").waitFor();
    const taskBefore = await page.evaluate(async () => {
      const session = await window.localAgent.getProject();
      const loaded = await window.localAgent.taskRequest(session.payload.active_thread.id, "task.list");
      return loaded.payload.tasks[0];
    });
    assert.equal(taskBefore.usage.api_calls, 0);
    assert(taskBefore.verification.every(test => test.ok));
    assert(fs.readFileSync(path.join(project,"calculator.py"),"utf8").includes("a - b"));
    assert(fs.readFileSync(path.join(taskBefore.workspace,"calculator.py"),"utf8").includes("a + b"));
    await screenshot("desktop-v04-task-report.png");
    await page.getByRole("button", {name:"接受已验证报告", exact:true}).click();
    await page.locator('[data-task-status="completed"]').waitFor();
    checks.push("Autonomous task uses Mock Ollama, actual worktree/tools/tests, zero API and verified report approval");
    blockPlanning = true;
    await page.getByLabel("Autonomous task goal").fill("Cancel a blocked Planning request");
    await page.getByRole("button",{name:"启动自主任务",exact:true}).click();
    await page.getByRole("button",{name:"允许一次",exact:true}).click();
    await page.waitForFunction(() => !!document.querySelector('.task-live-controls'));
    const cancel = page.getByRole("button",{name:"取消当前任务",exact:true});
    await cancel.waitFor();
    assert(await cancel.isEnabled());
    const planningDeadline = Date.now() + 10000;
    while (!planningRequests && Date.now() < planningDeadline) await new Promise(resolve => setTimeout(resolve,100));
    assert.equal(planningRequests, 1);
    const taskPanel = page.locator(".task-panel");
    await taskPanel.evaluate(el => el.scrollTop = el.scrollHeight);
    const cancelRect = await cancel.boundingBox();
    const taskRect = await taskPanel.boundingBox();
    assert(cancelRect.y >= taskRect.y && cancelRect.y + cancelRect.height <= taskRect.y + taskRect.height);
    await cancel.click();
    await page.locator('[data-task-status="cancelled"]').waitFor();
    blockPlanning = false;
    const cancelledTask = await page.evaluate(async () => {
      const session = await window.localAgent.getProject();
      return (await window.localAgent.taskRequest(session.payload.active_thread.id,"task.list")).payload.tasks[0];
    });
    await page.getByRole("button",{name:"任务诊断 " + cancelledTask.id.slice(0,8),exact:true}).click();
    const diagnosticPanel = page.getByLabel("任务诊断 report",{exact:true});
    await diagnosticPanel.waitFor();
    assert((await diagnosticPanel.innerText()).includes("TASK_CANCELLED"));
    assert(await diagnosticPanel.getByRole("button",{name:"复制诊断 JSON",exact:true}).isEnabled());
    assert(await diagnosticPanel.getByRole("button",{name:"复制诊断 Markdown",exact:true}).isEnabled());
    checks.push("Sticky Task Cancel stops a blocked Planning request; persisted sanitized JSON/Markdown diagnostics are accessible");

    // Exercise ordinary Settings navigation first (App closes the Task panel).
    // Then update saved defaults through RPC while the zero-budget panel stays
    // mounted, covering stale caches from other configuration clients as well.
    const defaultsBeforeBudgetCheck = await page.evaluate(async () => (await window.localAgent.taskRequest("","task.settings.get")).payload.config);
    const saveOnlineDefaults = async calls => {
      await toggleSettings(page);
      await page.getByRole("button",{name:"模型与连接",exact:true}).click();
      await page.getByLabel("Default execution policy",{exact:true}).selectOption("api-only");
      for (const role of ["planner","executor","reviewer"]) await page.getByLabel(role + " profile",{exact:true}).selectOption(profileIds["api-reviewer"]);
      await page.getByLabel("Default api_calls",{exact:true}).fill(String(calls));
      await page.getByLabel("Default api_tokens",{exact:true}).fill("30000");
      await page.getByRole("button",{name:"保存模型配置",exact:true}).click();
      await page.getByText(/^模型配置已保存，(?:API连接验证完成；运行任务快照不变。|运行任务快照不变；未自动探测本地服务。)$/).waitFor();
      await toggleSettings(page);
    };
    await saveOnlineDefaults(0);
    await page.getByRole("button",{name:"Task",exact:true}).click();
    const requestsBeforeBlock = modelRequests.length;
    await page.getByLabel("Autonomous task goal").fill("Show exact zero-budget preflight rejection");
    await page.getByRole("button",{name:"启动自主任务",exact:true}).click();
    await page.getByRole("button",{name:"允许一次",exact:true}).click();
    const budgetDetail = page.getByLabel("Budget rejection details",{exact:true});
    await budgetDetail.waitFor();
    assert((await budgetDetail.innerText()).includes("task / api_calls"));
    assert((await budgetDetail.innerText()).includes("Limit 0 · Used/reserved 0 · This request 1"));
    assert.equal(modelRequests.length,requestsBeforeBlock);
    await page.evaluate(async () => {
      const {config} = (await window.localAgent.taskRequest("","task.settings.get")).payload;
      config.budget.api_calls = 6;
      await window.localAgent.taskRequest("","task.settings.update",{config});
    });
    await page.getByLabel("Autonomous task goal").fill("Use fresh Settings for API Planner and fix calculator");
    await page.getByRole("button",{name:"启动自主任务",exact:true}).click();
    await page.getByRole("button",{name:"允许一次",exact:true}).click();
    await page.locator('[data-task-status="awaiting_approval"]').waitFor({timeout:60000});
    const latestBudgetTask = await page.evaluate(async () => {
      const session = await window.localAgent.getProject();
      return (await window.localAgent.taskRequest(session.payload.active_thread.id,"task.list")).payload.tasks;
    });
    const freshTask = latestBudgetTask.find(t => t.goal === "Use fresh Settings for API Planner and fix calculator");
    const blockedTask = latestBudgetTask.find(t => t.goal === "Show exact zero-budget preflight rejection");
    assert.equal(freshTask.config.strategy,"api-only");
    assert.equal(freshTask.config.budget.api_calls,6);
    assert.equal(blockedTask.config.budget.api_calls,0);
    assert.equal(freshTask.resolved_roles.planner.model,"api-reviewer");
    assert.equal(freshTask.usage.api_calls,4);
    assert.equal(freshTask.usage.reserved_tokens,480);
    assert(freshTask.verification.every(v => v.ok));
    assert(fs.readFileSync(path.join(freshTask.workspace,"calculator.py"),"utf8").includes("a + b"));
    assert(freshTask.report.diff.includes("+    return a + b"));
    checks.push("Mounted Task panel uses latest Settings for API-only Planner; zero budget gives field-level rejection without HTTP; fresh budget runs real Mock API patch/unittest/Diff and preserves old snapshot");
    await page.evaluate(config => window.localAgent.taskRequest("","task.settings.update",{config}), defaultsBeforeBudgetCheck);
    await page.getByRole("button", {name:"Task", exact:true}).click();
    await page.getByRole("button", {name:"Task", exact:true}).click();
    await page.waitForFunction(() => document.querySelector('[aria-label="任务策略"]')?.value === "local-first");
    // Select Single Agent using the actual Task UI. Other role bindings remain local.
    await page.getByLabel("任务策略",{exact:true}).selectOption("single-agent");
    await page.getByText("模型与预算",{exact:true}).click();
    await page.getByLabel("executor task profile",{exact:true}).selectOption(profileIds["api-reviewer"]);
    await page.getByRole("button",{name:"使用长任务预算",exact:true}).click();
    assert.equal(await page.getByLabel("api_tokens",{exact:true}).inputValue(),"10000000");
    assert.equal(await page.getByLabel("executor task profile",{exact:true}).inputValue(),profileIds["api-reviewer"]);
    await page.getByLabel("api_calls",{exact:true}).fill("12");
    await page.getByLabel("api_tokens",{exact:true}).fill("250000");
    assert.equal(await page.getByLabel("planner task profile",{exact:true}).count(),0);
    const m1Start = modelRequests.length;
    await page.getByLabel("Autonomous task goal").fill("M1 Single Agent: inspect calculator, run failing tests, fix, retest and inspect diff");
    await page.getByRole("button",{name:"启动自主任务",exact:true}).click();
    await page.getByRole("button",{name:"允许一次",exact:true}).click();
    let m1Task;
    const m1Deadline = Date.now() + 60000;
    while (Date.now() < m1Deadline) {
      m1Task = await page.evaluate(async () => {
        const session = await window.localAgent.getProject();
        return (await window.localAgent.taskRequest(session.payload.active_thread.id,"task.list")).payload.tasks.find(t => t.goal.startsWith("M1 Single Agent"));
      });
      if (m1Task && ["awaiting_approval","paused","failed"].includes(m1Task.status)) break;
      await new Promise(resolve => setTimeout(resolve,200));
    }
    assert.equal(m1Task.status,"awaiting_approval",m1Task.reason);
    assert.equal(m1Task.config.strategy,"single-agent");
    assert.equal(m1Task.planning_attempts ?? 0,0);
    assert.equal(m1Task.escalations,0);
    assert.equal(modelRequests.length-m1Start,6);
    assert(modelRequests.slice(m1Start).every(r => r.model === "api-reviewer" && r.url.endsWith("/chat/completions")));
    assert(m1Task.calls.every(c => c.role === "executor"));
    assert(m1Task.verification.every(r => r.ok));
    assert(fs.readFileSync(path.join(m1Task.workspace,"calculator.py"),"utf8").includes("a + b  # M1 fix"));
    assert(fs.readFileSync(path.join(project,"calculator.py"),"utf8").includes("a - b"));
    assert(m1Task.report.diff.includes("M1 fix"));
    await screenshot("desktop-m1-single-agent.png");
    checks.push("M1 Single Agent UI: one online Executor, six model rounds, real failing tests/patch/retest/Diff, no Planner/Reviewer/escalation requests");
    const callsBeforeReconnect = modelRequests.length;
    const backendPort = (await page.evaluate(() => window.localAgent.getAgentStatus())).port;
    await page.evaluate(() => {
      globalThis.__lcaSocketRestored = false;
      window.localAgent.onAgentEvent(event => {
        if (event.type === 'connection.restored') globalThis.__lcaSocketRestored = true;
      });
    });
    // Close only this test Electron process's exact backend TCP connection.
    // No token inspection, arbitrary process kill, network policy or OS changes.
    await application.evaluate((_, port) => {
      const sockets = process._getActiveHandles().filter(handle =>
        handle.remotePort === port && String(handle.remoteAddress).endsWith('127.0.0.1') && !handle.destroyed);
      if (sockets.length !== 1) throw new Error('Expected one owned Agent connection');
      sockets[0].destroy();
    }, backendPort);
    await page.waitForFunction(() => globalThis.__lcaSocketRestored === true, undefined, {timeout:30000});
    assert.equal((await page.evaluate(() => window.localAgent.getAgentStatus())).state,'ready');
    const reconnectedTask = await page.evaluate(async ({thread,id}) =>
      (await window.localAgent.taskRequest(thread,'task.list')).payload.tasks.find(task=>task.id===id),
      {thread:m1Task.thread_id,id:m1Task.id});
    assert.equal(reconnectedTask.status,'awaiting_approval');
    assert.deepEqual(reconnectedTask.plan.steps,m1Task.plan.steps);
    assert.deepEqual(reconnectedTask.usage,m1Task.usage);
    assert.equal(modelRequests.length,callsBeforeReconnect);
    assert(await page.locator('.composer textarea').isEnabled());
    checks.push('Actual Electron backend socket interruption reconnects and resynchronizes task state without replay, budget reset or model requests');
    await page.getByRole("button", {name:"Task", exact:true}).click();

    const retainedMemory = m1Task.plan.execution.working_memory;
    assert(retainedMemory.sequence >= 5);
    assert(retainedMemory.changed_paths.includes("calculator.py"));
    assert.equal(retainedMemory.last_command.exit_code,0);
    const beforeInspectingMemory = modelRequests.length;
    await page.getByRole("button", {name:"更多",exact:true}).click();
    await page.getByRole("menuitem", {name:"任务计划",exact:true}).click();
    const memorySection = page.locator('.context-section').filter({has:page.getByRole("heading",{name:m1Task.goal,exact:true})});
    const memoryDetail = memorySection.locator('details.agent-context-evidence');
    await memoryDetail.waitFor();
    assert.equal(await memoryDetail.getAttribute('open'),null);
    await memoryDetail.locator('summary').click();
    assert((await memoryDetail.innerText()).includes("不代表当前文件已通过验证"));
    assert((await memoryDetail.innerText()).includes("calculator.py"));
    assert((await memoryDetail.innerText()).includes("Exit 0（历史）"));
    await page.locator('.composer textarea').fill('Unsent draft while inspecting execution context');
    assert.equal(await page.locator('.composer textarea').isEnabled(),true);
    await page.locator('.composer textarea').fill('');
    assert.equal(modelRequests.length,beforeInspectingMemory);
    await page.getByRole("button", {name:"更多",exact:true}).click();
    await page.getByRole("menuitem", {name:"任务计划",exact:true}).click();
    checks.push("Actual Plan UI exposes collapsed durable tool facts and historical test results without covering composer or requesting models");

    // Zero-budget snapshots above remain unchanged. The following UI tests
    // start new unified turns, which now correctly honor saved API limits.
    await page.evaluate(async()=>{
      const {config}=(await window.localAgent.taskRequest('','task.settings.get')).payload;
      await window.localAgent.taskRequest('','task.settings.update',{config:{...config,budget:{...config.budget,api_calls:100,api_tokens:2000000,global_api_calls:1000,global_api_tokens:20000000}}});
    });
    for (const panel of ["Task", "Context", "Git", "任务计划", "运行诊断"]) {
      if (["任务计划", "运行诊断"].includes(panel)) {
        await page.getByRole("button", {name:"更多",exact:true}).click();
        await page.getByRole("menuitem", {name:panel,exact:true}).click();
      } else await page.getByRole("button", {name: panel, exact: true}).click();
      const composer = await page.locator(".composer").boundingBox();
      const drawer = await page.locator(".conversation-shell > aside, .conversation-shell > .diagnostics-panel").boundingBox();
      assert(drawer.y + drawer.height <= composer.y + 2, `${panel} overlaps composer`);
      const previous = await page.locator(".execution-summary").count();
      await page.locator(".composer textarea").fill(`Inspect project with ${panel} open`);
      await page.locator(".composer textarea").press("Enter");
      await page.waitForFunction(count => document.querySelectorAll(".execution-summary").length > count, previous);
      await page.locator(".send-button").waitFor({state: "visible"});
      checks.push(`Send works with ${panel} open and composer remains unobstructed`);
    }
    await page.getByRole("button", {name:"更多",exact:true}).click();
    await page.locator('.conversation').dispatchEvent('scroll');
    await page.getByRole('menu',{name:'更多',exact:true}).waitFor({state:'visible'});
    await page.evaluate(()=>document.dispatchEvent(new Event('scroll')));
    await page.getByRole('menu',{name:'更多',exact:true}).waitFor({state:'hidden'});
    await page.getByRole("button", {name:"更多",exact:true}).click();
    await page.getByRole("menuitem", {name:"运行诊断",exact:true}).click();
    checks.push('Streaming conversation scroll preserves the real action menu; document scroll still dismisses it and Diagnostics remains clickable');
    assert(await page.locator(".message.agent h3").count() > 0);
    assert(await page.locator(".message.agent table").count() > 0);
    const codeBlock = page.locator(".message.agent .code-block").filter({hasText:"print('local agent')"}).first();
    await codeBlock.getByRole("button", {name:"复制代码", exact:true}).click();
    await codeBlock.getByRole("button", {name:"已复制", exact:true}).waitFor();
    let copied = "";
    for (let retry = 0; retry < 10; retry++) {
      copied = await application.evaluate(({clipboard}) => clipboard.readText());
      if (copied.includes("print('local agent')")) break;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    if (!copied.includes("print('local agent')")) {
      const probe = await application.evaluate(({clipboard}) => {clipboard.writeText("lca-native-clipboard-probe"); return clipboard.readText();});
      if (probe === "lca-native-clipboard-probe") throw new Error(`Code copy failed while native clipboard is available: ${JSON.stringify(copied)}`);
      skipped.push("Native clipboard readback unavailable in this Windows session; renderer copy acknowledgement observed, OS clipboard content requires real-session verification");
      checks.push("Markdown headings, fenced code, tables and copy button acknowledgement");
    } else checks.push("Markdown headings, fenced code, tables and actual code clipboard");

    const blockedPlan = await page.evaluate(async () => {
      const session = await window.localAgent.getProject();
      const thread = session.payload.active_thread.id;
      const created = await window.localAgent.planRequest(thread, "plan.create", {goal: "Blocked submission fixture", steps: [{description: "Resolve blocker"}]});
      const plan = created.payload.plans[0];
      await window.localAgent.planRequest(thread, "plan.step.update", {plan_id: plan.id, step_id: plan.steps[0].id, state: "blocked"});
      return {thread, plan: plan.id, step: plan.steps[0].id};
    });
    const beforeDraftFailure=modelRequests.length;
    const draftSettings=(await page.evaluate(()=>window.localAgent.taskRequest('','task.settings.get'))).payload.config;
    await page.evaluate(config=>window.localAgent.taskRequest('','task.settings.update',{config:{...config,budget:{...config.budget,api_calls:0}}}),draftSettings);
    await page.locator(".composer textarea").fill("Keep this draft when start fails");
    await page.locator(".composer textarea").press("Enter");
    await page.locator(".composer .error-banner").waitFor();
    assert.equal(await page.locator(".composer textarea").inputValue(), "Keep this draft when start fails");
    assert.equal(modelRequests.length,beforeDraftFailure);
    const recoveredPlan = await page.evaluate(ids => window.localAgent.planRequest(ids.thread, "plan.recover", {plan_id:ids.plan}), blockedPlan);
    const recoveredStep = recoveredPlan.payload.plans.find(p => p.id === blockedPlan.plan).steps[0];
    assert.equal(recoveredStep.state,"in_progress");
    assert.equal(recoveredStep.executions.at(-1).tool,"list_directory");
    assert.equal(recoveredStep.executions.at(-1).status,"succeeded");
    // Recovery discovers real state; it must not manufacture completed evidence.
    assert.notEqual(recoveredStep.state,"completed");
    await page.evaluate(ids => window.localAgent.planRequest(ids.thread, "plan.step.update", {plan_id: ids.plan, step_id: ids.step, state: "skipped"}), blockedPlan);
    await page.evaluate(config=>window.localAgent.taskRequest('','task.settings.update',{config}),draftSettings);
    checks.push("Failed send preserves draft");
    checks.push("Blocked plan safely recovers through a real workspace probe without forged completion or replay");

    await page.locator(".composer textarea").fill("slow-stream");
    await page.locator(".composer textarea").press("Enter");
    await page.locator(".stop-button").click();
    await page.locator(".send-button").waitFor({state: "visible"});
    checks.push("Stop cancels an active provider stream");

    await page.getByRole("button", {name: "New chat in calculator-project", exact: true}).click();
    await page.locator(".composer textarea").fill("A fresh thread can send messages");
    await page.locator(".composer textarea").press("Enter");
    await page.locator(".message.agent h3").waitFor();
    await page.locator(".send-button").waitFor({state: "visible"});
    await page.locator(".thread-item.active").click({button: "right"});
    await page.getByRole("menuitem",{name:"重命名",exact:true}).click();
    const renameDialog = page.getByRole("dialog",{name:"重命名会话",exact:true});
    await renameDialog.waitFor();
    const renameBounds = await renameDialog.boundingBox();
    const renameViewport = await page.evaluate(() => ({width:innerWidth,height:innerHeight}));
    assert(Math.abs(renameBounds.x + renameBounds.width/2 - renameViewport.width/2) < 3);
    assert(Math.abs(renameBounds.y + renameBounds.height/2 - renameViewport.height/2) < 3);
    assert.equal(await renameDialog.evaluate(e => e.closest(".sidebar")), null);
    await screenshot("desktop-v041-rename.png");
    await page.locator("#thread-rename-input").fill("验收会话");
    await page.locator("#thread-rename-input").press("Enter");
    await page.getByRole("button", {name: "验收会话", exact: true}).waitFor();
    await page.locator(".thread-row").filter({has:page.locator(".thread-item.active")}).getByRole("button",{name:"More actions for 验收会话",exact:true}).click();
    await page.getByRole("menuitem",{name:"重命名",exact:true}).click();
    await page.locator("#thread-rename-input").fill("Cancel this rename");
    await page.locator("#thread-rename-input").press("Escape");
    await page.getByRole("dialog",{name:"重命名会话",exact:true}).waitFor({state:"hidden"});
    await page.getByRole("button", {name: "验收会话", exact: true}).waitFor();
    checks.push("New thread sends; context/ellipsis menu opens centered rename, Enter saves and Escape cancels");

    await screenshot("desktop-dark.png");
    await page.getByRole("button", {name:"更多",exact:true}).click();
    await page.getByRole("menuitem", {name:"切换明暗主题",exact:true}).click();
    await screenshot("desktop-light.png");
    assert.equal(await page.locator(".workspace").evaluate(e => getComputedStyle(e).backgroundColor), "rgb(255, 255, 255)");
    assert.equal(await page.locator(".sidebar").evaluate(e => getComputedStyle(e).backgroundColor), "rgb(249, 249, 249)");
    checks.push("Light palette and native header follow the same theme");
    for (const width of [1180, 900]) {
      await application.evaluate(({BrowserWindow}, width) => BrowserWindow.getAllWindows()[0].setSize(width, 780), width);
      await page.getByRole("button", {name: "Context", exact: true}).click();
      await page.locator(".context-overlay").waitFor({state: "visible"});
      assert.equal(await page.locator(".topbar").evaluate(e => e.getBoundingClientRect().height), 44);
      assert.equal(await page.locator(".chat-header-actions").evaluate(e => getComputedStyle(e).flexWrap), "nowrap");
      const actionRects = await page.locator(".chat-header-actions > button").evaluateAll(nodes => nodes.map(e => ({top:e.getBoundingClientRect().top, right:e.getBoundingClientRect().right})));
      assert(actionRects.every(rect => Math.abs(rect.top - actionRects[0].top) < 1), "Every header action must share one row");
      assert(actionRects.every(rect => rect.top >= 44 && rect.right < width), "Chat actions belong below the native window buttons");
      await screenshot(`desktop-context-${width}.png`);
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "Horizontal page overflow");
      assert(await page.locator(".chat-header-actions").evaluate(e => e.scrollWidth <= e.clientWidth + 1), "Chat controls must fit without scrolling");
      await page.getByRole("button", {name: "Context", exact: true}).click();
      await page.locator(".context-overlay").waitFor({state: "hidden"});
      await toggleSettings(page);
      await page.getByRole("button",{name:"模型与连接",exact:true}).click();
      await page.getByLabel("Connection name",{exact:true}).waitFor();
      assert.equal(await page.getByLabel("Connection name",{exact:true}).evaluate(e => getComputedStyle(e).fontSize),"14px");
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "Settings page overflow");
      await screenshot(`desktop-v041-settings-${width}.png`);
      await toggleSettings(page);
    }
    checks.push("Light/dark themes, 1180/900px window sizes and panel layout");
    await application.close();
    page = await launch();
    await page.getByRole("button", {name: "验收会话", exact: true}).waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), "light");
    assert(await page.locator(".message.agent h3").count() > 0);
    checks.push("Restart restores thread, message history, expansion and theme");
    const restoredMemory = await page.evaluate(async ({id,thread}) => {
      const tasks = (await window.localAgent.taskRequest(thread,"task.list")).payload.tasks;
      return tasks.find(task=>task.id===id)?.plan?.execution?.working_memory;
    },{id:m1Task.id,thread:m1Task.thread_id});
    assert.deepEqual(restoredMemory,retainedMemory);
    checks.push("Actual Electron/Agent restart retains identical task working memory and historical verification facts");
    assert(await page.locator(".project-tree-name").filter({hasText:"ui-created-project"}).count() === 1);
    checks.push("Restart restores the project created through the dialog");
    await toggleSettings(page);
    await page.getByRole("button", {name:"模型与连接", exact:true}).click();
    await page.getByLabel("executor profile", {exact:true}).waitFor();
    assert.equal(await page.getByLabel("executor profile", {exact:true}).inputValue(), profileIds["task-executor"]);
    assert.equal(await page.getByLabel("escalation profile", {exact:true}).inputValue(), profileIds["api-escalation"]);
    const afterRestart = await page.evaluate(async () => (await window.localAgent.taskRequest("", "task.catalog.get")).payload.catalog);
    assert.deepEqual(afterRestart, persistedRouting.catalog);
    checks.push("Restart restores multiple connections, model identities and role routing");
    await toggleSettings(page);
    await page.locator(".project-tree-header.active").click();
    await application.close();
    page = await launch();
    assert.equal(await page.locator(".project-tree-header.active").getAttribute("aria-expanded"), "false");
    checks.push("Collapsed project remains collapsed after restart");
    // Compose in an inactive empty project: no database row until content is sent.
    const currentSession = await page.evaluate(() => window.localAgent.getProject());
    const currentCount = currentSession.payload.threads.length;
    await page.getByRole("button",{name:"New chat in ui-created-project",exact:true}).click();
    await page.waitForFunction(() => document.querySelector(".project-tree-header.active .project-tree-name")?.textContent === "ui-created-project");
    let otherSession = await page.evaluate(() => window.localAgent.getProject());
    assert.equal(otherSession.payload.threads.length, 0);
    await page.locator(".composer textarea").fill("Persist only this submitted conversation");
    await page.locator(".composer textarea").press("Enter");
    await page.locator(".execution-summary").waitFor();
    await page.locator(".send-button").waitFor({state:"visible"});
    otherSession = await page.evaluate(() => window.localAgent.getProject());
    assert.equal(otherSession.payload.threads.length, 1);
    const newId = otherSession.payload.active_thread.id;

    // Reproduce the common failed-delete case: a persisted paused task, with
    // zero API budget. This is an actual TaskService path, not a fabricated row.
    const deletionProject = path.join(data,"ui-created-project");
    fs.writeFileSync(path.join(deletionProject,"README.md"),"# Conversation deletion fixture\n");
    for (const args of [["config","user.name","Smoke"],["config","user.email","smoke@example.test"],["add","."],["commit","-qm","owned deletion fixture"]]) execFileSync("git",args,{cwd:deletionProject});
    const beforeDeleteRequests = modelRequests.length;
    const pauseReply = await page.evaluate(async ({thread,profile}) => {
      const config = structuredClone((await window.localAgent.taskRequest(thread,"task.settings.get")).payload.config);
      config.strategy = "single-agent";
      config.roles.executor = {model_profile_id:profile};
      config.budget.api_calls = 0;
      config.verification_commands = ["git diff --check"];
      return window.localAgent.taskRequest(thread,"task.start",{goal:"Persist a paused task for conversation deletion regression",config});
    },{thread:newId,profile:profileIds["api-reviewer"]});
    const pausedDeleteTaskId = pauseReply.payload.task.id;
    await page.getByRole("button",{name:"允许一次",exact:true}).click();
    let pausedDeleteTask;
    for (let attempt=0;attempt<100;attempt++) {
      pausedDeleteTask = (await page.evaluate(thread => window.localAgent.taskRequest(thread,"task.list"),newId)).payload.tasks.find(t=>t.id===pausedDeleteTaskId);
      if (pausedDeleteTask?.status==="paused") break;
      await new Promise(resolve=>setTimeout(resolve,100));
    }
    assert.equal(pausedDeleteTask.status,"paused");
    assert.equal(pausedDeleteTask.usage.api_calls,0);
    assert.equal(modelRequests.length,beforeDeleteRequests);
    assert.equal((await page.evaluate(() => window.localAgent.listProjects())).payload.projects.find(p => p.name === "calculator-project").thread_count, currentCount);
    await application.close();
    page = await launch();
    await page.waitForFunction(() => document.querySelector(".project-tree-name")?.textContent === "ui-created-project");
    assert.equal(await page.locator(".thread-item.active").count(), 1);
    await page.locator(".thread-item.active").click({button:"right"});
    await page.getByRole("menuitem",{name:"删除",exact:true}).click();
    const deleteDialog = page.getByRole("dialog",{name:"删除会话？",exact:true});
    await deleteDialog.getByRole("button",{name:"取消",exact:true}).click();
    assert.equal((await page.evaluate(() => window.localAgent.getProject())).payload.active_thread.id, newId);
    await page.locator(".thread-item.active").click({button:"right"});
    await page.getByRole("menuitem",{name:"删除",exact:true}).click();
    await deleteDialog.getByRole("button",{name:"删除会话",exact:true}).click();
    await deleteDialog.waitFor({state:"hidden"});
    assert.equal((await page.evaluate(() => window.localAgent.getProject())).payload.threads.length, 0);
    const cancelledDeleteStatus = execFileSync("uv",["run","--no-project","python","-c",
      "import sqlite3,json,sys; c=sqlite3.connect(sys.argv[1]); r=c.execute('SELECT data_json FROM autonomous_tasks WHERE plan_id=?',(sys.argv[2],)).fetchone(); print(json.loads(r[0])['status']); c.close()",
      path.join(data,"agent","local-coding-agent.sqlite3"),pausedDeleteTaskId],{cwd:root,encoding:"utf8"}).trim();
    assert.equal(cancelledDeleteStatus,"cancelled");
    assert.equal(modelRequests.length,beforeDeleteRequests);
    checks.push("Confirmed deletion cancels an actual persisted paused task with zero additional model requests and retained task audit");
    assert(fs.existsSync(path.join(data,"ui-created-project",".git")));
    await application.close();
    page = await launch();
    const emptyRestored = await page.evaluate(() => window.localAgent.getProject());
    assert.equal(emptyRestored.payload.threads.length,0);
    assert.equal(emptyRestored.payload.active_thread,null);
    await page.waitForFunction(() => !document.querySelector(".composer textarea").disabled);
    assert.equal(await page.locator(".sidebar-footer .status-title").count(), 0);
    await page.getByRole("button",{name:"Toggle sidebar",exact:true}).click();
    await application.close();
    page = await launch();
    assert.equal(await page.locator(".sidebar").isVisible(),false);
    assert.equal(await page.getByRole("button",{name:"Toggle sidebar",exact:true}).getAttribute("aria-expanded"),"false");
    await page.getByRole("button",{name:"Toggle sidebar",exact:true}).click();
    assert.equal(await page.locator(".sidebar").isVisible(),true);
    checks.push("Sidebar collapse survives restart and can be restored from the window row with an empty project and usable composer");
    checks.push("Compose selects the correct project, submitted chat survives restart, right-click Delete supports cancel and persistence without removing project files");

    // Real project menu/registration persistence; no model response is involved.
    const beforeProjectRequests = modelRequests.length;
    const projectListBefore = (await page.evaluate(() => window.localAgent.listProjects())).payload.projects;
    const calculatorBefore = projectListBefore.find(p => p.name === "calculator-project");
    const activeBefore = (await page.evaluate(() => window.localAgent.getProject())).payload.project.id;
    const projectRow = page.locator(".project-row").filter({has:page.getByText("calculator-project",{exact:true})});
    const moreRect = await projectRow.locator(".project-actions").boundingBox();
    const composeRect = await projectRow.locator(".project-new-chat").boundingBox();
    assert(moreRect.x + moreRect.width <= composeRect.x);
    const openCalculatorMenu = async () => page.getByRole("button",{name:"项目操作：calculator-project",exact:true}).click();
    await openCalculatorMenu();
    const menuLabels = await page.getByRole("menu",{name:"项目操作：calculator-project",exact:true}).getByRole("menuitem").allTextContents();
    assert.deepEqual(menuLabels.slice(0,3), ["新建会话",process.platform==="win32" ? "在文件资源管理器中打开" : "在文件管理器中打开","复制项目路径"]);
    assert.equal(menuLabels.at(-1),"移出项目");
    assert.equal(await page.getByRole("separator").count(),1);
    await screenshot("desktop-project-actions.png");
    await page.keyboard.press("End");
    assert.equal(await page.evaluate(() => document.activeElement.textContent),"移出项目");
    await page.keyboard.press("Escape");
    await openCalculatorMenu();
    await page.getByRole("menuitem",{name:"复制项目路径",exact:true}).click();
    assert.equal(fs.realpathSync.native(await application.evaluate(({clipboard})=>clipboard.readText())),fs.realpathSync.native(project));
    await application.evaluate(({shell})=>{
      globalThis.projectMenuOriginalOpen = shell.openPath;
      globalThis.projectMenuOpenWait = new Promise(resolve=>{globalThis.projectMenuOpenResolve=resolve;});
      shell.openPath=async folder=>{globalThis.projectMenuOpenResolve(folder);return "";};
    });
    try {
      await openCalculatorMenu();
      await page.getByRole("menuitem",{name:process.platform==="win32" ? "在文件资源管理器中打开" : "在文件管理器中打开",exact:true}).click();
      assert.equal(fs.realpathSync.native(await application.evaluate(()=>globalThis.projectMenuOpenWait)),fs.realpathSync.native(project));
      assert.equal((await page.evaluate(()=>window.localAgent.getProject())).payload.project.id,activeBefore);
    } finally {await application.evaluate(({shell})=>{shell.openPath=globalThis.projectMenuOriginalOpen;});}
    const wasExpanded = await projectRow.locator(".project-tree-header").getAttribute("aria-expanded") === "true";
    await openCalculatorMenu();
    await page.getByRole("menuitem",{name:wasExpanded ? "折叠会话" : "展开会话",exact:true}).click();
    assert.equal(await projectRow.locator(".project-tree-header").getAttribute("aria-expanded"),String(!wasExpanded));
    assert.equal((await page.evaluate(()=>window.localAgent.getProject())).payload.project.id,activeBefore);
    checks.push("Project ellipsis is immediately before compose; keyboard menu, scoped folder open, native path copy and expansion preserve the active project");

    const counts = () => JSON.parse(execFileSync("uv",["run","--no-project","python","-c",
      "import sqlite3,json,sys; c=sqlite3.connect(sys.argv[1]); p=sys.argv[2]; t=[r[0] for r in c.execute('SELECT id FROM threads WHERE project_id=?',(p,))]; a=[r[0] for r in c.execute('SELECT id FROM task_plans WHERE thread_id IN (SELECT id FROM threads WHERE project_id=?)',(p,))]; n=c.execute('SELECT count(*) FROM model_requests WHERE plan_id IN (SELECT id FROM task_plans WHERE thread_id IN (SELECT id FROM threads WHERE project_id=?))',(p,)).fetchone()[0]; print(json.dumps([len(t),len(a),n])); c.close()",
      path.join(data,"agent","local-coding-agent.sqlite3"),calculatorBefore.id],{cwd:root,encoding:"utf8"}));
    const auditBefore = counts();
    assert(auditBefore[0]>0 && auditBefore[1]>0 && auditBefore[2]>0);
    const originalCode = fs.readFileSync(path.join(project,"calculator.py"));
    const worktreesBefore = execFileSync("git",["worktree","list","--porcelain"],{cwd:project,encoding:"utf8"});
    const confirmRemoval = async name => {
      await page.getByRole("button",{name:"项目操作："+name,exact:true}).click();
      await page.getByRole("menuitem",{name:"移出项目",exact:true}).click();
      return page.getByRole("dialog",{name:"移出项目？",exact:true});
    };
    let removeDialog = await confirmRemoval("calculator-project");
    await removeDialog.getByRole("button",{name:"取消",exact:true}).click();
    assert.equal((await page.evaluate(()=>window.localAgent.listProjects())).payload.projects.length,2);
    removeDialog = await confirmRemoval("calculator-project");
    await removeDialog.getByRole("button",{name:"移出项目",exact:true}).click();
    await removeDialog.waitFor({state:"hidden"});
    assert.equal((await page.evaluate(()=>window.localAgent.getProject())).payload.project.id,activeBefore);
    assert.deepEqual(counts(),auditBefore);
    assert.deepEqual(fs.readFileSync(path.join(project,"calculator.py")),originalCode);
    assert.equal(execFileSync("git",["worktree","list","--porcelain"],{cwd:project,encoding:"utf8"}),worktreesBefore);
    await application.close(); page=await launch();
    assert.equal(await page.getByRole("button",{name:"项目操作：calculator-project",exact:true}).count(),0);
    await application.evaluate(({dialog},folder)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[folder]});},project);
    await page.locator(".projects-heading").getByRole("button",{name:"添加工程",exact:true}).click();
    await page.getByRole("menuitem",{name:"打开已有目录",exact:true}).click();
    await page.waitForFunction(()=>document.querySelector(".project-tree-header.active")?.textContent.includes("calculator-project"));
    const reopened = (await page.evaluate(()=>window.localAgent.getProject())).payload;
    assert.equal(reopened.project.id,calculatorBefore.id);
    assert.deepEqual(reopened.threads.map(t=>t.id).sort(),calculatorBefore.threads.map(t=>t.id).sort());
    assert(reopened.messages.length>0);
    assert.deepEqual(counts(),auditBefore);
    checks.push("Inactive project removal supports cancel, persists across restart and restores original conversations, task audit and Git worktrees on adding the same folder");

    removeDialog = await confirmRemoval("calculator-project");
    await removeDialog.getByRole("button",{name:"移出项目",exact:true}).click();
    await removeDialog.waitFor({state:"hidden"});
    assert.equal((await page.evaluate(()=>window.localAgent.getProject())).payload.project.id,activeBefore);
    removeDialog = await confirmRemoval("ui-created-project");
    await removeDialog.getByRole("button",{name:"移出项目",exact:true}).click();
    await removeDialog.waitFor({state:"hidden"});
    assert.equal((await page.evaluate(()=>window.localAgent.getProject())).payload.project,null);
    assert.equal(await page.getByRole("button",{name:"Go back",exact:true}).isEnabled(),false);
    await application.close(); page=await launch();
    assert.equal((await page.evaluate(()=>window.localAgent.listProjects())).payload.projects.length,0);
    assert.equal((await page.evaluate(()=>window.localAgent.getProject())).payload.project,null);
    assert(fs.existsSync(path.join(project,"calculator.py")) && fs.existsSync(path.join(deletionProject,"README.md")));
    assert.equal(modelRequests.length,beforeProjectRequests);
    checks.push("Removing active and last projects selects a safe fallback or empty landing, prunes navigation and survives restart without deleting files or generating model requests");
    // Actual composer, actual HTTP protocol/tools/worktree; no second task form.
    await application.evaluate(({dialog},folder)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[folder]});},project);
    await page.evaluate(profile=>window.localAgent.openProject('profile:'+profile),profileIds['api-reviewer']);
    await page.getByRole('button',{name:'New chat in calculator-project',exact:true}).waitFor();
    await page.getByRole('button',{name:'New chat in calculator-project',exact:true}).click();
    await page.evaluate(config=>window.localAgent.taskRequest('','task.settings.update',{config:{...config,
      budget:{...config.budget,api_calls:12,global_api_calls:100,api_tokens:250000,global_api_tokens:2000000}}}),defaultsBeforeBudgetCheck);
    assert.equal(await page.getByLabel('对话执行方式',{exact:true}).count(),0);
    await page.getByLabel('Chat model',{exact:true}).selectOption('profile:'+profileIds['api-reviewer']);
    await page.evaluate(async id=>{
      const session=(await window.localAgent.getProject()).payload;
      const thread=(await window.localAgent.createThread('profile:'+id)).payload.thread;
      return window.localAgent.taskRequest(thread.id,'task.start',{goal:'Conversation acceptance: fix calculator and independently test',entrypoint:'conversation',config_overrides:{strategy:'single-agent',roles:{executor:{model_profile_id:id}}}});
    },profileIds['api-reviewer']);
    await page.getByRole('button',{name:'允许一次',exact:true}).click();
    const waitConversation=async(minCalls=0)=>{
      const deadline=Date.now()+60000;
      while(Date.now()<deadline) {
        const task=await page.evaluate(async()=>{const p=(await window.localAgent.getProject()).payload;return (await window.localAgent.taskRequest(p.active_thread.id,'task.list')).payload.tasks[0];});
        if(task?.usage.api_calls>minCalls && ['awaiting_approval','paused','failed'].includes(task.status)) return task;
        await new Promise(resolve=>setTimeout(resolve,200));
      }
      throw new Error('Conversation Task did not settle');
    };
    const conversation=await waitConversation();
    assert.equal(conversation.status,'awaiting_approval',conversation.reason);
    const completedIds=conversation.plan.steps.map(s=>s.id);
    await page.locator('[data-conversation-task="'+conversation.id+'"]').waitFor();
    assert.equal(await page.getByLabel('Autonomous task goal').count(),0);
    await page.locator('.send-button').waitFor({state:'visible'});
    await page.evaluate(task=>window.localAgent.taskRequest(task.thread_id,'task.continue',{task_id:task.id,prompt:'Append native follow-up: create FOLLOWUP.md and retest',followup_id:'legacy-continuation-regression',confirm_workspace:true}),conversation);
    const followed=await waitConversation(conversation.usage.api_calls);
    assert.equal(followed.status,'awaiting_approval',followed.reason);
    assert.equal(followed.id,conversation.id);assert.equal(followed.workspace,conversation.workspace);
    assert(completedIds.every(id=>followed.plan.steps.some(s=>s.id===id && s.state==='completed')));
    assert(fs.readFileSync(path.join(followed.workspace,'FOLLOWUP.md'),'utf8').includes('verified'));
    const inline=page.locator('[data-conversation-task="'+followed.id+'"]');
    await inline.scrollIntoViewIfNeeded();
    const inlineBounds=await inline.boundingBox();
    const conversationBounds=await page.locator('.conversation').boundingBox();
    assert(inlineBounds.x>=conversationBounds.x && inlineBounds.x+inlineBounds.width<=conversationBounds.x+conversationBounds.width,'Inline task must fit the chat column, never a clipped horizontal panel');
    assert(await inline.getByRole('button',{name:'接受已验证结果',exact:true}).isVisible());
    await screenshot('desktop-conversation-development.png');
    const beforeRestartCalls=modelRequests.length;
    await application.close();page=await launch();
    await page.locator('[data-conversation-task="'+followed.id+'"]').waitFor();
    assert.equal(await page.getByLabel('对话执行方式',{exact:true}).count(),0);
    const restored=(await page.evaluate(()=>window.localAgent.getProject())).payload;
    assert.deepEqual(restored.messages.filter(m=>m.role==='user').map(m=>m.content),[
      'Conversation acceptance: fix calculator and independently test','Append native follow-up: create FOLLOWUP.md and retest']);
    const persisted=(await page.evaluate(thread=>window.localAgent.taskRequest(thread,'task.list'),followed.thread_id)).payload.tasks;
    assert.equal(persisted.length,1);assert.deepEqual(persisted[0].usage,followed.usage);
    assert.equal(modelRequests.length,beforeRestartCalls);
    assert(await page.locator('.composer textarea').isEnabled());
    checks.push('Legacy conversation Task IPC retains one Task/Worktree, real HTTP tools, immutable Completed steps, cumulative budget and persisted messages across restart without another request');
    // Unified UI: the user never selects a mode. Existing legacy assertions above stay intact.
    await page.getByRole('button',{name:'New chat in calculator-project',exact:true}).click();
    await page.getByLabel('Chat model',{exact:true}).selectOption('profile:'+profileIds['api-reviewer']);
    const waitUnified=async(previous)=>{
      const deadline=Date.now()+60000;
      while(Date.now()<deadline){
        const session=(await page.evaluate(()=>window.localAgent.getProject())).payload;
        if(session.active_thread){
          const run=(await page.evaluate(t=>window.localAgent.taskRequest(t,'task.runtime.list'),session.active_thread.id)).payload.runtimes[0];
          if(run && run.id!==previous && ['completed','paused','failed'].includes(run.phase))return {...run,thread_id:session.active_thread.id};
        }
        const approval=page.getByRole('button',{name:'允许一次',exact:true});
        if(await approval.count())await approval.click();
        await new Promise(resolve=>setTimeout(resolve,100));
      }
      throw Error('Unified runtime did not settle');
    };
    await page.locator('.composer textarea').fill('Unified question: 请解释 Python 装饰器');await page.locator('.composer textarea').press('Enter');
    const question=await waitUnified();
    assert.equal(question.intent,'question');assert.equal(question.plan_id,null);assert.deepEqual(question.changed_paths,[]);assert.deepEqual(question.verification,[]);
    await page.locator('.composer textarea').fill('Unified acceptance: implement calculator change and verify');await page.locator('.composer textarea').press('Enter');
    const changed=await waitUnified(question.id);
    assert.equal(changed.intent,'complex');assert.equal(changed.outcome,'completed_verified',changed.reason);
    assert(changed.plan.steps.every(step=>step.state==='completed'));
    assert(changed.verification.some(result=>result.ok && result.command.includes('unittest') && result.exit_code===0));
    assert(fs.readFileSync(path.join(project,'calculator.py'),'utf8').includes('# unified'));
    const completedStepIds=changed.plan.steps.map(step=>step.id);
    await page.locator('.composer textarea').fill('Unified follow-up: create the requested documentation');await page.locator('.composer textarea').press('Enter');
    const appended=await waitUnified(changed.id);
    assert.equal(appended.outcome,'completed_verified',appended.reason);
    assert.equal(appended.thread_id,changed.thread_id);
    assert(fs.readFileSync(path.join(project,'UNIFIED_FOLLOWUP.md'),'utf8').includes('verified'));
    const plans=(await page.evaluate(t=>window.localAgent.planRequest(t,'plan.list'),changed.thread_id)).payload.plans;
    assert(completedStepIds.every(id=>plans.some(plan=>plan.steps.some(step=>step.id===id && step.state==='completed'))));
    const resultCard=page.getByLabel('Agent 执行结果',{exact:true});await resultCard.scrollIntoViewIfNeeded();
    const rect=await resultCard.boundingBox(),column=await page.locator('.conversation').boundingBox();
    assert(rect.x>=column.x && rect.x+rect.width<=column.x+column.width);
    await resultCard.getByRole('button',{name:'查看当前诊断',exact:true}).click();
    await resultCard.getByText('当前诊断快照',{exact:true}).waitFor();
    const noReplay=modelRequests.length;
    await application.close();page=await launch();
    await page.getByLabel('Agent 执行结果',{exact:true}).waitFor();
    const reloaded=(await page.evaluate(()=>window.localAgent.getProject())).payload;
    assert.equal(reloaded.active_thread.id,changed.thread_id);
    assert.equal(reloaded.messages.filter(m=>m.role==='user').length,3);
    assert.equal(modelRequests.length,noReplay);
    assert.equal(await page.getByLabel('对话执行方式',{exact:true}).count(),0);
    assert(await page.locator('.composer textarea').isEnabled());
    checks.push('Unified composer routes question without a plan, complex native plan with automatic real unittest/Diff, same-chat follow-up, immutable completed steps, on-demand diagnosis and restart without replay or mode selection');
    await page.locator('.composer textarea').fill('Unified queued question: 请解释 Python 装饰器');
    const beforeQueued=modelRequests.length;
    await page.locator('.composer textarea').press('Enter');
    await page.locator('.stop-button').waitFor();
    while(modelRequests.length===beforeQueued)await new Promise(resolve=>setTimeout(resolve,20));
    await page.locator('.composer textarea').fill('请解释装饰器如何保留函数元数据');
    await page.locator('.followup-send-button').click();
    await page.waitForFunction(()=>document.querySelector('.composer textarea')?.value==='');
    const queued=await waitUnified(appended.id);
    assert.equal(queued.phase,'completed',queued.reason);
    const runtimeEvents=(await page.evaluate(t=>window.localAgent.taskRequest(t,'task.runtime.events',{export:true}),queued.thread_id)).payload;
    assert(runtimeEvents.events.some(e=>e.kind==='followup.queued'));
    assert.equal(runtimeEvents.events.filter(e=>e.run_id===queued.id && e.kind==='followup.applied').length,1);
    assert(runtimeEvents.events.some(e=>e.kind==='response.completed' && e.request_id));
    assert(runtimeEvents.json_path && fs.existsSync(runtimeEvents.json_path));
    assert(Array.isArray(JSON.parse(fs.readFileSync(runtimeEvents.json_path,'utf8'))));
    assert(await page.locator('.composer textarea').isEnabled());
    checks.push('v0.6 running composer accepts a durable follow-up before the first response ends; applies it once and exports real correlated HTTP events without breaking chat');
    await page.getByRole('button',{name:'Context',exact:true}).click();
    const knowledge=page.getByRole('region',{name:'项目知识',exact:true});
    await knowledge.locator('summary').filter({hasText:'项目长期记忆与工程检索'}).click();
    await knowledge.getByLabel('记忆标题',{exact:true}).fill('桌面记忆验收');
    await knowledge.getByLabel('记忆内容',{exact:true}).fill('本工程使用 unittest，交付摘要使用中文。');
    await knowledge.getByRole('button',{name:'保存并确认',exact:true}).click();
    await knowledge.getByText('桌面记忆验收',{exact:true}).waitFor();
    const memoryRow=knowledge.locator('li').filter({hasText:'桌面记忆验收'});
    await memoryRow.getByRole('button',{name:'编辑',exact:true}).click();
    await knowledge.getByLabel('记忆内容',{exact:true}).fill('本工程使用 unittest，已通过桌面编辑验收。');
    await knowledge.getByRole('button',{name:'保存并确认',exact:true}).click();
    await knowledge.getByText('本工程使用 unittest，已通过桌面编辑验收。',{exact:true}).waitFor();
    const memoryBefore=(await page.evaluate(t=>window.localAgent.taskRequest(t,'knowledge.get'),queued.thread_id)).payload;
    assert(memoryBefore.memories.some(m=>m.title==='桌面记忆验收'&&m.revision===2));
    await application.close();page=await launch();
    const memoryAfter=(await page.evaluate(t=>window.localAgent.taskRequest(t,'knowledge.get'),queued.thread_id)).payload;
    assert(memoryAfter.memories.some(m=>m.title==='桌面记忆验收'&&m.revision===2));
    const item=memoryAfter.memories.find(m=>m.title==='桌面记忆验收');
    await page.evaluate(({t,id})=>window.localAgent.taskRequest(t,'knowledge.delete',{id}),{t:queued.thread_id,id:item.id});
    const deleted=(await page.evaluate(t=>window.localAgent.taskRequest(t,'knowledge.get'),queued.thread_id)).payload;
    assert(!deleted.memories.some(m=>m.title==='桌面记忆验收'));
    assert(await page.locator('.model-select option[value="auto"]').count()===1);
    assert(await page.locator('.composer textarea').isEnabled());
    checks.push('v0.8 real Electron Context memory create/edit/persistence across application restart/delete; automatic model option and composer remain available (Mock HTTP only)');
    writeSuccess();
  } catch (error) {
    if (application) {
      const page = application.windows()[0];
      if (page) {
        await screenshot("desktop-failure.png").catch(() => {});
        console.error(await page.evaluate(() => ({draft: document.querySelector(".composer textarea")?.value,
          stop: !!document.querySelector(".stop-button"), errors: [...document.querySelectorAll(".error-banner")].map(e => e.textContent),
          messages: document.querySelectorAll(".message.agent").length, metrics: document.querySelectorAll(".execution-summary").length})));
      }
    }
    if (fs.existsSync(path.join(data, "desktop", "logs"))) fs.cpSync(path.join(data, "desktop", "logs"), path.join(reportDir, "desktop-smoke-logs"), {recursive: true});
    fs.writeFileSync(path.join(reportDir, reportName), JSON.stringify({ok: false, checks, error: String(error), errors}, null, 2));
    throw error;
  } finally {
    if (application) await application.close().catch(() => {});
    if (mcpProcess && mcpProcess.exitCode === null) {
      const exited = new Promise(resolve => mcpProcess.once("exit", resolve));
      mcpProcess.kill();
      await exited;
    }
    provider.closeAllConnections();
    await new Promise(resolve => provider.close(resolve));
    const resolved = path.resolve(data);
    assert(resolved.startsWith(path.resolve(os.tmpdir()) + path.sep) && path.basename(resolved).startsWith("lca-ui-"));
    fs.rmSync(resolved, {recursive: true, force: true});
  }
}
main().catch(error => {console.error(error); process.exitCode = 1;});
