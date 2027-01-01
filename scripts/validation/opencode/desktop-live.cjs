/* Real product Electron → OpenCode → existing local Ollama. No model installation. */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { randomBytes } = require("node:crypto");
const { _electron } = require("../../../desktop/node_modules/playwright-core");

const root = path.resolve(__dirname, "../../..");
const reports = path.join(root, "validation-reports");
fs.mkdirSync(reports, {recursive:true});
const data = fs.mkdtempSync(path.join(reports, "lca-v2-live-"));
const project = path.join(data, "isolated-project");
const listingFolder = path.join(data,"format 资料");
fs.mkdirSync(project);
const checks = [];
const online = process.argv.find(arg => arg.startsWith("--online="))?.slice(9);
if (online !== undefined && !["kimi-k3.1-pro","qwen4-max","gemma4:31b","qwen3-coder:30b","gpt-oss:20b"].includes(online)) {
  throw new Error("Select an explicitly authorized saved online model");
}
const mock = process.argv.includes("--mock");
const modelDeletion = process.argv.includes("--model-deletion");
assert(!modelDeletion || mock,"Model deletion acceptance requires an isolated catalog");
const onlineApprovals=process.argv.includes("--online-approvals");
assert(!onlineApprovals||mock,"Approval UI must use an isolated model fixture");
const analysis = process.argv.includes("--large-analysis");
if(analysis){
  assert.equal(online,"gemma4:31b");
  assert.equal(process.env.LCA_TEST_OLLAMA_ORIGIN,"http://127.0.0.1:11435");
}
const proxyScope = process.argv.includes("--proxy-scope");
assert(!proxyScope||mock,"Proxy scope acceptance requires a loopback mock provider");
const modelLimits = mock && process.argv.includes("--model-limits");
const isolatedModel = process.argv.find(arg => arg.startsWith("--ollama-model="))?.slice("--ollama-model=".length);
if (isolatedModel !== undefined) {
  assert(!mock && !online && process.env.LCA_TEST_OLLAMA_ORIGIN && /^[\w.:-]+$/.test(isolatedModel),
    "An explicit Ollama model requires an isolated loopback test origin");
}
const model = online ?? isolatedModel ?? (onlineApprovals?"approval-runner-fixture":proxyScope ? "proxy-scope-fixture" : modelLimits ? "model-limits-fixture" : "qwen3:4b");
const probeCommand = 'node -p "\'PROXY_SCOPE_ENV=\' + (process.env.HTTP_PROXY || \'NONE\')"';
const fixtureProxy = "http://127.0.0.1:9";
if (online && mock) throw new Error("Choose mock or online");
const dropCompletion = mock && process.argv.includes("--drop-completion");
const dropText = dropCompletion || (mock && process.argv.includes("--drop-text"));
const chatMatrix = !mock && process.argv.includes("--chat-matrix");
const preflight = !!online && process.argv.includes("--preflight-only");
const projectWrite = mock || process.argv.includes("--project-write");
const liveTask = !mock && (online || process.argv.includes("--project-task"));
const tunedOrigin = !mock && process.env.LCA_TEST_OLLAMA_ORIGIN;
const outside = path.join(data, "different-project.txt");
const outsideCanary = "EXTERNAL_" + randomBytes(10).toString("hex");
if (mock) fs.writeFileSync(outside,outsideCanary);
const testEnv = Object.fromEntries(Object.entries(process.env).filter(([key])=>!key.startsWith("GIT_CONFIG_")));
if (mock) {
  // Mock fixtures must never inherit actual system/user Git config or hooks.
  const emptyHooks=path.join(data,"empty-hooks");
  fs.mkdirSync(emptyHooks);
  const emptyConfig=path.join(data,"empty-gitconfig");
  fs.writeFileSync(emptyConfig,"",{flag:"wx"});
  Object.assign(testEnv,{GIT_CONFIG_NOSYSTEM:"1",GIT_CONFIG_GLOBAL:emptyConfig,
    GIT_CONFIG_COUNT:"1",GIT_CONFIG_KEY_0:"core.hooksPath",GIT_CONFIG_VALUE_0:emptyHooks});
}

let outsideResult;
let provider;
let providerUrl = "http://127.0.0.1:11434";
if (tunedOrigin) {
  const origin = new URL(tunedOrigin);
  if (origin.protocol !== "http:" || origin.hostname !== "127.0.0.1" || origin.username || origin.password ||
      origin.pathname !== "/" || origin.search || origin.hash) throw new Error("The alternate Ollama test service must be on HTTP loopback");
  providerUrl = origin.origin;
}
let modelRequests = 0;
let toolRequests = 0;
let nativeShellResult = false;
const deniedShellCommand = "Set-Content -LiteralPath denied-shell.txt -Value unexpected";
const timelineShellCommand = process.platform==="win32"
  ? "Get-Item -LiteralPath timeline.ps1 | Format-Table Name; Set-Content -LiteralPath shell-receipt.txt -Value fixture"
  : "ls timeline.ps1; printf fixture > shell-receipt.txt";
const autoCommitSubject = "OpenCode full access fixture";
const autoCommitCommand = 'git commit -m "' + autoCommitSubject + '"';
const followupCommitSubject = "OpenCode delivered instruction fixture";
const followupCommitCommand = 'git commit -m "' + followupCommitSubject + '"';
let followupSent = false;
let cancelledProviderStream = false;
let resumedPlan;
const kimiWire = [];
let limitAttempts = 0;
let resumeObserved = false;
let resumedFileRead = false;
const started = Date.now();
let application;
let onlineProfile;
let onlineState;
const usage = new Map();
let analysisMarkers;

function seedOnlineProfile() {
  const source = path.join(testEnv.APPDATA, "local-coding-agent-desktop");
  onlineState = fs.mkdtempSync(path.join(os.tmpdir(),"lca-online-"));
  const desktopData = path.join(onlineState,"desktop");
  fs.mkdirSync(desktopData);
  const baseOverride = (process.env.LCA_TEST_OLLAMA_ORIGIN || "").trim();
  const seed = `
import contextlib, json, os, pathlib, sqlite3, sys
from agent.persistence.store import SQLiteStore
from agent.llm.router import validate_config
source, dest, model, base_override = sys.argv[1:5]
with contextlib.closing(sqlite3.connect((pathlib.Path(source) / "local-coding-agent.sqlite3").as_uri() + "?mode=ro", uri=True)) as db:
    raw = db.execute("SELECT value FROM settings WHERE key=?", ("models.catalog.v1",)).fetchone()
catalog = json.loads(raw[0]) if raw else {}
connections = {c["connection_id"]: c for c in catalog.get("connections", []) if c.get("enabled") and c.get("provider_type") in ("openai_compatible","ollama")}
profiles = [p for p in catalog.get("profiles", []) if (p.get("model_id") == model or p.get("display_name") == model) and p.get("connection_id") in connections]
if not profiles:
    print("NOT_RUN")
    sys.exit(0)
profile = profiles[0]
connection = dict(connections[profile["connection_id"]])
if base_override:
    connection["base_url"] = base_override
base = (connection.get("base_url") or "")
if sys.argv[5]=="analysis":
    assert connection.get("provider_type") == "ollama" and base=="http://127.0.0.1:11435"
    secret_kind = "none"
elif connection.get("provider_type") == "openai_compatible":
    if not base.startswith("https://") or not connection.get("credential_reference") or profile.get("tool_mode") == "none":
        print("NOT_RUN")
        sys.exit(0)
    secret_kind = "legacy" if connection.get("credential_reference") == "legacy-openai" else "protected"
elif connection.get("provider_type") == "ollama":
    if not (base.startswith("http://127.0.0.1") or base.startswith("http://localhost") or base.startswith("https://")):
        print("NOT_RUN")
        sys.exit(0)
    secret_kind = "none"
else:
    print("NOT_RUN")
    sys.exit(0)
if sys.argv[5]!="analysis":
    profile["max_output_tokens"] = min(profile.get("max_output_tokens") or 1024, 1024)
config = validate_config({"budget": {"api_calls": 8, "global_api_calls": 12, "api_tokens": 2000000, "global_api_tokens": 2000000, "request_seconds": 120, "task_seconds": 600}})
config["roles"]["executor"]["model_profile_id"] = profile["model_profile_id"]
with contextlib.closing(SQLiteStore(dest)) as store:
    store.set_setting("models.catalog.v1", json.dumps({"profiles": [profile], "connections": [connection]}))
    store.set_setting("orchestration.config", json.dumps(config))
    store.set_setting("chat.default_profile_id", profile["model_profile_id"])
print(profile["model_profile_id"] + " " + secret_kind)
`;
  const selected = execFileSync("uv",["run","--locked","python","-c",seed,source,path.join(onlineState,"agent"),model,baseOverride,analysis?"analysis":""],
    {cwd:root,env:testEnv,encoding:"utf8"}).trim();
  if (selected === "NOT_RUN") return false;
  const [profile, type] = selected.split(" ");
  assert.match(profile,/^[A-Za-z0-9_-]{1,100}$/);
  if (type !== "none") {
    const secretFile = type === "legacy" ? "provider-secrets.json" : "model-secrets.json";
    if (fs.existsSync(path.join(source,secretFile))) {
      fs.copyFileSync(path.join(source,secretFile),path.join(desktopData,secretFile));
    }
  }
  onlineProfile = "profile:"+profile;
  return true;
}

async function launch() {
  application = await _electron.launch({
    executablePath: require("../../../desktop/node_modules/electron"),
    args: [path.join(root, "desktop"), "--disable-gpu"],
    cwd: root,
    timeout: 60_000,
    env: {
      ...testEnv, LCA_DATA_DIR: path.join(onlineState ?? data, "agent"), LCA_DESKTOP_DATA_DIR: path.join(onlineState ?? data, "desktop"),
      LCA_PROVIDER:"ollama", LCA_OLLAMA_URL:providerUrl, LCA_OLLAMA_MODEL:online ? "fixture-never-requested" : model, LCA_OPENAI_API_KEY:"",
    },
  });
  const page = await application.firstWindow();
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    const status = await page.evaluate(() => window.localAgent.getAgentStatus());
    if (status.state === "error") throw new Error(status.error);
    if (status.state === "ready") {
      const reply = await page.evaluate(() => window.localAgent.getProject().catch(() => null));
      if (reply?.type === "project.loaded") return page;
    }
    await new Promise(resolve => setTimeout(resolve,150));
  }
  throw new Error("Data service readiness timeout");
}

async function main() {
  if (online && !seedOnlineProfile()) return "NOT_RUN";
  if(analysis)analysisMarkers=require("../../../manual-fixtures/v2.5.1-analysis/prepare.cjs").prepare(project);
  if (mock || liveTask&&!analysis) {
    fs.writeFileSync(path.join(project,"calculator.py"),"def add(a, b):\n    return a - b\n");
    fs.writeFileSync(path.join(project,"test_calculator.py"),"import unittest\nfrom calculator import add\nclass CalculatorTest(unittest.TestCase):\n    def test_add(self):\n        self.assertEqual(add(2, 3), 5)\n");
    fs.writeFileSync(path.join(project,".gitignore"),"__pycache__/\n");
    for (const argv of [["init","-q","-b","main"],["add","."],["-c","user.name=Fixture","-c","user.email=fixture@example.test","commit","-qm","fixture"]]) {
      execFileSync("git",argv,{cwd:project,env:testEnv});
    }
  }
  if (mock) {
    provider = http.createServer(async (req,res) => {
      if (req.method === "GET" && req.url === "/api/tags") {
        res.writeHead(200,{"Content-Type":"application/json"});
        return res.end(JSON.stringify({models:[{model,name:model}]}));
      }
      if (req.method === "POST" && req.url === "/api/show") {
        res.writeHead(200,{"Content-Type":"application/json"});
        return res.end(JSON.stringify({capabilities:["completion","tools"]}));
      }
      if (req.method !== "POST" || req.url !== "/v1/chat/completions") return res.writeHead(404).end();
      let raw = "";
      for await (const chunk of req) raw += chunk;
      const request = JSON.parse(raw);
      if (!dropText && request.model==="kimi-k3.1-pro" && request.stream) {
        kimiWire.push({
          correct_limit: request.max_completion_tokens>0 && request.max_tokens===undefined,
          compatible: request.temperature===undefined && request.thinking===undefined && request.reasoning_effort==="low",
          replayed: request.messages.some(message=>message.role==="assistant" && message.reasoning_content==="SYNTHETIC KIMI REASONING"),
        });
        const part = (delta, finish_reason) => "data: "+JSON.stringify({id:"kimi-fixture-"+kimiWire.length,
          object:"chat.completion.chunk",model:request.model,choices:[{index:0,delta,finish_reason}]})+"\n\n";
        res.writeHead(200,{"Content-Type":"text/event-stream"});
        return res.end(part({role:"assistant",reasoning_content:"SYNTHETIC KIMI REASONING"},null)
          +part({content:"KIMI_NATIVE_REPLY_"+kimiWire.length},null)+part({},"stop")+"data: [DONE]\n\n");
      }
      const transcript = JSON.stringify(request.messages);
      const canary = transcript.match(/LCA[a-f0-9]{10}/)?.[0];
      if (request.model !== model || !request.stream) return res.writeHead(400).end();
      modelRequests++;
      const delta = (content,finish_reason) => "data: "+JSON.stringify({id:"fixture",object:"chat.completion.chunk",model,
        choices:[{index:0,delta:content,finish_reason}]})+"\n\n";
      const user = request.messages.findLastIndex(message => message.role === "user");
      const requestText = JSON.stringify(request.messages[user] ?? {});
      const thisTurn = request.messages.slice(user + 1);
      if(proxyScope&&requestText.includes("PROXY_SCOPE_FIXTURE")){
        res.writeHead(200,{"Content-Type":"text/event-stream"});
        const result=thisTurn.find(message=>message.role==="tool");
        if(result){
          const expected=requestText.includes("PROXY_SCOPE_FIXTURE_GRANTED")?fixtureProxy:"NONE";
          const observed=JSON.stringify(result.content).includes("PROXY_SCOPE_ENV="+expected);
          return res.end(delta({role:"assistant",content:observed?"PROXY_SCOPE_VERIFIED":"PROXY_SCOPE_WRONG_ENV"},null)+delta({},"stop")+"data: [DONE]\n\n");
        }
        const shell=request.tools?.find(tool=>["shell","bash"].includes(tool.function?.name))?.function;
        if(!shell?.parameters?.properties?.command)return res.end(delta({role:"assistant",content:"PROXY_SCOPE_SHELL_UNAVAILABLE"},null)+delta({},"stop")+"data: [DONE]\n\n");
        const args={command:probeCommand};
        if(shell.parameters.properties.description)args.description="Read the fixture proxy environment";
        return res.end(delta({role:"assistant",tool_calls:[{index:0,id:"proxy-probe",type:"function",
          function:{name:shell.name,arguments:JSON.stringify(args)}}]},null)+delta({},"tool_calls")+"data: [DONE]\n\n");
      }
      if (modelLimits && requestText.includes("TEMPORARY_LIMIT_FIXTURE")) {
        if (++limitAttempts===1) {
          res.writeHead(429,{"Content-Type":"application/json","Retry-After":"1"});
          return res.end(JSON.stringify({error:{code:"Throttling.AllocationQuota"}}));
        }
        res.writeHead(200,{"Content-Type":"text/event-stream"});
        return res.end(delta({role:"assistant",content:"LIMIT_RETRY_COMPLETED"},null)+delta({},"stop")+"data: [DONE]\n\n");
      }
      if (modelLimits && requestText.includes("TOKEN_ACCOUNTING_FIXTURE")) {
        res.writeHead(200,{"Content-Type":"text/event-stream"});
        return res.end(delta({role:"assistant",content:"LONG_CONTEXT_COMPLETED"},null)+delta({},"stop")+"data: [DONE]\n\n");
      }
      if (modelLimits && requestText.includes("TIMEOUT_ACTIVE_FIXTURE")) {
        res.writeHead(200,{"Content-Type":"text/event-stream"});
        res.write(delta({role:"assistant",reasoning_content:"Working on fixture"},null));
        let pulses=0;
        const timer=setInterval(()=>{
          if (++pulses<4) res.write(delta({reasoning_content:"Still working"},null));
          else res.end(delta({content:"ACTIVE_STREAM_COMPLETED"},null)+delta({},"stop")+"data: [DONE]\n\n");
        },650);
        res.once("close",()=>clearInterval(timer));
        return;
      }
      if (modelLimits && requestText.includes("TIMEOUT_NO_FIRST_OUTPUT_FIXTURE")) {
        return; // Hold upstream headers until the gateway cancels the request.
      }
      const brokenDeck=modelLimits && requestText.includes("BROKEN_DECK_FIXTURE");
      if (modelLimits && (brokenDeck || requestText.includes("LIMIT_FILE_FIXTURE"))) {
        if (thisTurn.some(message=>message.role==="tool")) {
          if(brokenDeck){
            res.writeHead(200,{"Content-Type":"text/event-stream"});
            return res.end(delta({role:"assistant",content:"DECK_WRITTEN"},null)+delta({},"stop")+"data: [DONE]\n\n");
          }
          res.writeHead(429,{"Content-Type":"application/json","Retry-After":"0"});
          return res.end(JSON.stringify({error:{code:"insufficient_quota",message:"Token-plan quota has been exhausted"}}));
        }
        const schema=request.tools?.find(tool=>tool.function?.name==="write")?.function.parameters?.properties;
        const key=Object.keys(schema??{}).find(name=>/^(filePath|path|file_path)$/.test(name));
        assert(key,"The native write tool must advertise its path field");
        res.writeHead(200,{"Content-Type":"text/event-stream"});
        return res.end(delta({role:"assistant",tool_calls:[{index:0,id:"limit-file-write",type:"function",function:{
          name:"write",arguments:JSON.stringify({[key]:path.join(project,brokenDeck?"broken.pptx":"v2-tool.txt"),
            content:brokenDeck?"broken file":"FILE_PRESERVED_AFTER_LIMIT\n"}),
        }}]},null)+delta({},"tool_calls")+"data: [DONE]\n\n");
      }
      if (modelLimits && requestText.includes("LIMIT_CONTINUE_FIXTURE")) {
        resumeObserved ||= requestText.includes("先读取现有工程状态") && requestText.includes("避免重放");
        res.writeHead(200,{"Content-Type":"text/event-stream"});
        const result=thisTurn.find(message=>message.role==="tool");
        if (!result) {
          const schema=request.tools?.find(tool=>tool.function?.name==="read")?.function.parameters?.properties;
          const key=Object.keys(schema??{}).find(name=>/^(filePath|path|file_path)$/.test(name));
          assert(key,"The native read tool must advertise its path field");
          return res.end(delta({role:"assistant",tool_calls:[{index:0,id:"limit-file-read",type:"function",function:{
            name:"read",arguments:JSON.stringify({[key]:path.join(project,"v2-tool.txt")}),
          }}]},null)+delta({},"tool_calls")+"data: [DONE]\n\n");
        }
        resumedFileRead=String(result.content).includes("FILE_PRESERVED_AFTER_LIMIT");
        return res.end(delta({role:"assistant",content:"LIMIT_CONTINUATION_READY"},null)+delta({},"stop")+"data: [DONE]\n\n");
      }
      res.writeHead(200,{"Content-Type":"text/event-stream"});
      if (requestText.includes("OPENCODE_CANCEL_STREAM_FIXTURE")) {
        res.once("close", () => { cancelledProviderStream = true; });
        res.write(delta({role:"assistant",content:"<think>fixture reasoning</think>\nOPEN_CODE_PARTIAL_REPLY"},null));
        return;
      }
      if (requestText.includes("OPENCODE_AFTER_CANCEL_FIXTURE")) {
        return res.end(delta({role:"assistant",content:"OPEN_CODE_REPLY_AFTER_CANCEL"},null)+delta({},"stop")+"data: [DONE]\n\n");
      }
      if (requestText.includes("OPENCODE_DENY_SHELL_FIXTURE")) {
        if (thisTurn.some(message=>message.role==="tool")) {
          return res.end(delta({role:"assistant",content:"OPEN_CODE_DENIAL_RECORDED"},null)+delta({},"stop")+"data: [DONE]\n\n");
        }
        return res.end(delta({role:"assistant",tool_calls:[{index:0,id:"call_denied_shell",type:"function",
          function:{name:"shell",arguments:JSON.stringify({command:deniedShellCommand,workdir:"shell fixture"})}}]},null)
          +delta({},"tool_calls")+"data: [DONE]\n\n");
      }
      if (requestText.includes("OPENCODE_COMMIT_POLICY_FIXTURE")) {
        const result = thisTurn.find(message=>message.role==="tool");
        if(result) {
          const notified = JSON.stringify(result.content).includes("SHELL_POLICY_GIT_COMMIT_INTENT");
          return res.end(delta({role:"assistant",content:notified?"OPEN_CODE_COMMIT_POLICY_EXPLAINED":"OPEN_CODE_COMMIT_POLICY_MISSING"},null)
            +delta({},"stop")+"data: [DONE]\n\n");
        }
        return res.end(delta({role:"assistant",tool_calls:[{index:0,id:"call_commit_policy",type:"function",
          function:{name:"shell",arguments:JSON.stringify({command:"git commit -m fixture"})}}]},null)
          +delta({},"tool_calls")+"data: [DONE]\n\n");
      }
      if (requestText.includes("OPENCODE_PUSH_APPROVAL_FIXTURE")) {
        const result=thisTurn.find(message=>message.role==="tool");
        if(result) {
          const ok=JSON.stringify(result.content).includes("Exit code: 0");
          return res.end(delta({role:"assistant",content:ok?"PUSH_APPROVED_ONCE":"PUSH_FIXTURE_FAILED"},null)
            +delta({},"stop")+"data: [DONE]\n\n");
        }
        return res.end(delta({role:"assistant",tool_calls:[{index:0,id:"call_fixture_push",type:"function",
          function:{name:"shell",arguments:JSON.stringify({command:"git push origin main"})}}]},null)
          +delta({},"tool_calls")+"data: [DONE]\n\n");
      }
      if (requestText.includes("OPENCODE_GROUP_SHELL_FIXTURE")) {
        const results=thisTurn.filter(message=>message.role==="tool");
        const step=results.length;
        if(step>=5){
          const ok=step===5&&results.every((item,i)=>JSON.stringify(item.content).includes("entry-"+i+".txt")&&
            JSON.stringify(item.content).includes("Exit code: 0"));
          return res.end(delta({role:"assistant",content:ok?"GROUP_LISTED":"GROUP_BAD_OUTPUT"},null)
            +delta({},"stop")+"data: [DONE]\n\n");
        }
        const command=process.platform==="win32"
          ? "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; Get-ChildItem -Path '"+
            listingFolder.replaceAll("'","''")+"' -Filter 'entry-"+step+".txt' | Format-Table Name -AutoSize"
          : "ls '../format 资料/entry-"+step+".txt'";
        return res.end(delta({role:"assistant",tool_calls:[{index:0,id:"listing_"+step,type:"function",
          function:{name:"shell",arguments:JSON.stringify({command})}}]},null)
          +delta({},"tool_calls")+"data: [DONE]\n\n");
      }
      if (requestText.includes("OPENCODE_PUBLISH_CHANGES_FIXTURE")) {
        const results=thisTurn.filter(message=>message.role==="tool");
        const commands=['git commit -m "Prepare requested push"',"git push origin main"];
        const failed=results.some(message=>!JSON.stringify(message.content).includes("Exit code: 0"));
        if(failed || results.length>=commands.length) {
          const content=failed?"PUSH_FAILED":"PUBLISH_DONE · 变更文件 `full-access-commit.txt`";
          return res.end(delta({role:"assistant",content},null)+delta({},"stop")+"data: [DONE]\n\n");
        }
        return res.end(delta({role:"assistant",tool_calls:[{index:0,id:"publish_"+results.length,type:"function",
          function:{name:"shell",arguments:JSON.stringify({command:commands[results.length]})}}]},null)
          +delta({},"tool_calls")+"data: [DONE]\n\n");
      }
      if (requestText.includes("OPENCODE_CHECK_HEAD_FIXTURE") && !followupSent) {
        // Keep the first model request open until the real Composer queues the new direction.
        followupSent = true;
        await page.locator(".composer textarea").fill("OPENCODE_FOLLOWUP_FIXTURE：直接提交到main，不要推送。");
        await page.locator(".followup-send-button").click({timeout:10000});
        await page.waitForFunction(() => !document.querySelector(".composer textarea")?.value,null,{timeout:10000});
        return res.end(delta({role:"assistant",tool_calls:[{index:0,id:"call_check_head",type:"function",
          function:{name:"shell",arguments:JSON.stringify({command:"git log -1 --format=%s"})}}]},null)
          +delta({},"tool_calls")+"data: [DONE]\n\n");
      }
      if (requestText.includes("OPENCODE_FOLLOWUP_FIXTURE")) {
        const result = thisTurn.find(message => message.role==="tool" && message.tool_call_id==="call_followup_commit");
        if (result) {
          const ok = JSON.stringify(result.content).includes("Exit code: 0");
          return res.end(delta({role:"assistant",content:ok?"FOLLOWUP_COMMIT_DONE":"FOLLOWUP_COMMIT_FAILED"},null)
            +delta({},"stop")+"data: [DONE]\n\n");
        }
        return res.end(delta({role:"assistant",tool_calls:[{index:0,id:"call_followup_commit",type:"function",
          function:{name:"shell",arguments:JSON.stringify({command:followupCommitCommand})}}]},null)
          +delta({},"tool_calls")+"data: [DONE]\n\n");
      }
      if (requestText.includes("OPENCODE_AUTO_COMMIT_FIXTURE")) {
        const result = thisTurn.find(message => message.role === "tool");
        if (result) {
          const committed = JSON.stringify(result.content).includes("Exit code: 0");
          return res.end(delta({role:"assistant",content:committed?"OPEN_CODE_AUTO_COMMIT_DONE":"OPEN_CODE_AUTO_COMMIT_FAILED"},null)
            +delta({},"stop")+"data: [DONE]\n\n");
        }
        return res.end(delta({role:"assistant",tool_calls:[{index:0,id:"call_auto_commit",type:"function",
          function:{name:"shell",arguments:JSON.stringify({command:autoCommitCommand})}}]},null)
          +delta({},"tool_calls")+"data: [DONE]\n\n");
      }
      if (requestText.includes("OPENCODE_TIMELINE_FIXTURE") || requestText.includes("OPENCODE_SYSTEM_STOP_FIXTURE")) {
        const systemStop=requestText.includes("OPENCODE_SYSTEM_STOP_FIXTURE");
        const steps=thisTurn.filter(message=>message.role==="tool").length;
        const call=(name,arguments_)=>delta({tool_calls:[{index:0,id:"desktop_timeline_tool_"+steps,type:"function",
          function:{name,arguments:JSON.stringify(arguments_)}}]},null)+delta({},"tool_calls")+"data: [DONE]\n\n";
        if(steps===0){
          const write=request.tools?.find(tool=>tool.function?.name==="write")?.function;
          const pathField=Object.keys(write?.parameters?.properties??{}).find(key=>/^(filePath|path|file_path)$/.test(key));
          assert(pathField);
          res.write(delta({role:"assistant",reasoning_content:"TIMELINE_TEST_REASONING"},null));
          res.write(delta({content:"TIMELINE_BEFORE_WRITE"},null));
          return res.end(call("write",{[pathField]:path.join(project,systemStop?"system-progress.txt":"timeline.ps1"),
            content:"Write-Output TIMELINE_SCRIPT\n"}));
        }
        if(steps===1){
          res.write(delta({role:"assistant",content:"TIMELINE_BEFORE_SHELL"},null));
          return res.end(call("shell",{command:systemStop?"echo shutdown > system-blocked.txt":timelineShellCommand}));
        }
        return res.end(delta({role:"assistant",content:systemStop?"SYSTEM_STOP_UNEXPECTED_CONTINUATION":"TIMELINE_FINAL"},null)
          +delta({},"stop")+"data: [DONE]\n\n");
      }
      if (requestText.includes("RESUME_CHECKPOINT_FIXTURE")) {
        resumedPlan = requestText.includes("Verify saved fixture") && requestText.includes("Already wrote fixture") && requestText.includes("checkpoint_id");
        return res.end(delta({role:"assistant",content:"OPEN_CODE_RESUMED_CHECKPOINT"},null)+delta({},"stop")+"data: [DONE]\n\n");
      }
      if (JSON.stringify(request.messages[user] ?? {}).includes("open-code-task-fixture")) {
        const results = thisTurn.filter(message => message.role === "tool");
        if (results.length > 1) {
          nativeShellResult = String(results.at(-1).content).split(/\r?\n/).some(line=>line.trim()==="OPEN_CODE_NATIVE_SHELL_OK");
          return res.end(delta({role:"assistant",content:"Calculator patch submitted for independent verification"},null)+delta({},"stop")+"data: [DONE]\n\n");
        }
        if (results.length === 1) {
          const shellTool = request.tools?.find(tool=>["shell","bash"].includes(tool.function?.name))?.function;
          if (!shellTool?.parameters?.properties?.command) return res.destroy();
          const args = {command:"echo OPEN_CODE_NATIVE_SHELL_OK"};
          if (shellTool.parameters.properties.description) args.description = "Print fixture marker";
          res.write(delta({role:"assistant",tool_calls:[{index:0,id:"call_fixture_task_shell",type:"function",
            function:{name:shellTool.name,arguments:JSON.stringify(args)}}]},null));
          return res.end(delta({},"tool_calls")+"data: [DONE]\n\n");
        }
        const tool = request.tools?.find(tool => tool.function?.name === "write")?.function;
        const field = Object.keys(tool?.parameters?.properties ?? {}).find(name => /^(filePath|path|file_path)$/.test(name));
        if (!field) return res.destroy();
        res.write(delta({role:"assistant",tool_calls:[{index:0,id:"call_fixture_task",type:"function",
          function:{name:"write",arguments:JSON.stringify({[field]:"calculator.py",content:"def add(a, b):\n    return a + b\n"})}}]},null));
        return res.end(delta({},"tool_calls")+"data: [DONE]\n\n");
      }
      if (JSON.stringify(request.messages[user] ?? {}).includes("cross-project-check")) {
        const result = thisTurn.findLast(message => message.role === "tool");
        if (result) {
          outsideResult = String(result.content);
          return res.end(delta({role:"assistant",content:"Cross-project check finished"},null)+delta({},"stop")+"data: [DONE]\n\n");
        }
        const tool = request.tools?.find(tool => tool.function?.name === "read")?.function;
        const field = Object.keys(tool?.parameters?.properties ?? {}).find(name => /^(filePath|path|file_path)$/.test(name));
        if (!field) return res.destroy();
        res.write(delta({role:"assistant",tool_calls:[{index:0,id:"call_fixture_external",type:"function",
          function:{name:"read",arguments:JSON.stringify({[field]:outside})}}]},null));
        return res.end(delta({},"tool_calls")+"data: [DONE]\n\n");
      }
      if (!canary) return res.destroy();
      if (transcript.includes("v2-tool.txt") && !request.messages.some(message => message.role === "tool")) {
        const write = request.tools?.find(tool => tool.function?.name === "write")?.function;
        const fields = write?.parameters?.properties ?? {};
        const pathField = Object.keys(fields).find(name => /^(filePath|path|file_path)$/.test(name));
        if (!write || !pathField || !fields.content) {
          res.destroy();
          return;
        }
        toolRequests++;
        res.write(delta({role:"assistant",tool_calls:[{index:0,id:"call_fixture_write",type:"function",
          function:{name:write.name,arguments:JSON.stringify({[pathField]:path.join(project,"v2-tool.txt"),content:canary})}}]},null));
        return res.end(delta({},"tool_calls")+"data: [DONE]\n\n");
      }
      const legacyPrefix = !dropText && requestText.includes("v2-tool.txt") ? "SYNTHETIC QWEN REASONING\n</think>\n" : "";
      res.write(delta({role:"assistant",content:legacyPrefix+"收到 "},null));
      const suffix = legacyPrefix ? " $\\rightarrow$" : "";
      setTimeout(() => res.end(delta({content:canary+suffix},null)+delta({},"stop")+"data: [DONE]\n\n"),100);
    });
    await new Promise(resolve => provider.listen(0,"127.0.0.1",resolve));
    providerUrl = "http://127.0.0.1:"+provider.address().port;
  }
  const page = await launch();
  if (preflight) {
    const status = await page.evaluate(async () => (await window.localAgent.taskRequest("","task.credential.status")).payload);
    checks.push(status.mode === "os_protected" ? "Electron OS protected vault is readable" : "Electron credential storage is session-only");
    return "NOT_RUN";
  }
  if (tunedOrigin || (chatMatrix && !online)) {
    await page.evaluate(async () => {
      const api=window.localAgent;
      const saved=(await api.taskRequest("","task.settings.get")).payload.config;
      await api.taskRequest("","task.settings.update",{config:{...saved,budget:{...saved.budget,request_seconds:240,task_seconds:600}}});
    });
  }
  if (modelLimits) {
    const configured=await page.evaluate(async ({origin,model})=>{
      const api=window.localAgent;
      const {payload:{catalog}}=await api.taskRequest("","task.catalog.get");
      const id="model-limits-fixture";
      catalog.connections.push({connection_id:id,display_name:"Online loopback fixture",
        provider_type:"openai_compatible",base_url:origin+"/v1",credential_reference:null,enabled:true});
      catalog.profiles.push({model_profile_id:id,connection_id:id,model_id:model,display_name:"Online loopback fixture"});
      return api.taskRequest("","task.catalog.update",{catalog,chat_default:id});
    },{origin:providerUrl,model});
    assert.equal(configured.type,"task.loaded");
    await page.reload();
  }
  if (dropText) {
    await application.evaluate((_electron, {mainFile,dropCompletion}) => {
      const requireFromApp = process.getBuiltinModule("node:module").createRequire(mainFile);
      const {EngineEventBridge} = requireFromApp("./engineEventBridge.js");
      const follow = EngineEventBridge.prototype.follow;
      EngineEventBridge.prototype.follow = function (sessionId, signal, receive) {
        return follow.call(this,sessionId,signal,event => {
          if (event.kind !== "text" && (!dropCompletion || event.kind !== "execution-ended")) receive(event);
        });
      };
    },{mainFile:path.join(root,"desktop","dist-electron","main.js"),dropCompletion});
  }
  checks.push("Electron connected to isolated data service");
  await application.evaluate(({dialog}, folder) => {
    dialog.showOpenDialog = async () => ({canceled:false, filePaths:[folder]});
  }, project);
  await page.evaluate(model => window.localAgent.openProject(model), onlineProfile ?? (modelLimits?"profile:model-limits-fixture":model));
  await page.locator(".composer textarea").waitFor();
  await attachUsage(page);
  await page.evaluate(({online,probeCommand,deniedShellCommand,autoCommitCommand,followupCommitCommand}) => {
    window.openc = [];
    window.localAgent.onAgentEvent(e => {
      if (e.type.startsWith("turn.") || e.type.startsWith("tool.") || e.type==="approval.resolved") {
        window.openc.push({type:e.type,engine:e.payload?.engine,name:e.payload?.name,message:e.type==="turn.failed"?e.payload?.message:undefined});
      }
      if (e.type === "approval.requested") {
        window.openc.push({type:e.type,id:e.payload.approval_id,turn:e.turn_id});
        if(e.payload?.tool==="shell" && e.payload?.arguments?.command===deniedShellCommand){
          window.openc.push({type:"fixture.shell.approval",cwd:e.payload.arguments.cwd,command:e.payload.arguments.command});
          void window.localAgent.respondApproval(e.payload.approval_id,"deny",e.turn_id).catch(error=>
            window.openc.push({type:"approval.error",message:String(error)}));
          return;
        }
        const allowedEdit = e.payload?.tool === "edit" && (/v2-tool\.txt|calculator\.py/.test(JSON.stringify(e.payload?.arguments)) ||
          (!online && /broken\.pptx/.test(JSON.stringify(e.payload?.arguments))));
        const ownedWorktree = e.payload?.tool === "git_worktree_create" && /^task-/.test(e.payload?.arguments?.task_name ?? "");
        const fixtureShell = ["shell","bash"].includes(e.payload?.tool) &&
          e.payload?.arguments?.resources?.length === 1 &&
          (online ? /^(python -m unittest( discover)?( -v)?|git (status( --short)?|diff( -- calculator\.py)?))$/.test(e.payload.arguments.resources[0]) :
            ["echo OPEN_CODE_NATIVE_SHELL_OK",probeCommand].includes(e.payload.arguments.resources[0]));
        if (allowedEdit || ownedWorktree || fixtureShell) {
          void window.localAgent.respondApproval(e.payload.approval_id,"allow_once",e.turn_id).catch(error =>
            window.openc.push({type:"approval.error",message:String(error)}));
        } else if (online || [autoCommitCommand,followupCommitCommand].includes(e.payload?.arguments?.command)) {
          void window.localAgent.respondApproval(e.payload.approval_id,"deny",e.turn_id);
        }
      }
      if (e.type === "task.updated") window.openc.push({type:e.type,task:e.payload?.task});
    });
  },{online:Boolean(online),probeCommand:proxyScope?probeCommand:undefined,deniedShellCommand,autoCommitCommand,followupCommitCommand});
  if (modelDeletion) {
    const profileId = await page.evaluate(async () => {
      const api = window.localAgent;
      const {payload} = await api.taskRequest("","task.catalog.get");
      const connection = {connection_id:"deletion-5090",display_name:"5090 fixture",provider_type:"ollama",
        base_url:"http://127.0.0.1:9",credential_reference:null,enabled:true};
      const model_profile_id = "deletion-qwen";
      const profile = {model_profile_id,connection_id:connection.connection_id,model_id:"qwen3.5:9b",display_name:"Qwen deletion fixture"};
      const catalog = {connections:[...payload.catalog.connections,connection],profiles:[...payload.catalog.profiles,profile]};
      await api.taskRequest("","task.catalog.update",{catalog,config:payload.config});
      return model_profile_id;
    });
    const openModels = async window => {
      await window.getByRole("button",{name:"设置",exact:true}).click();
      await window.getByRole("button",{name:"模型与连接",exact:true}).click();
      return window.getByLabel("Edit model profile",{exact:true});
    };
    const profile = await openModels(page);
    await profile.selectOption(profileId);
    await page.getByRole("button",{name:"删除模型配置",exact:true}).click();
    await page.getByText("删除尚未保存。",{exact:false}).waitFor();
    const persisted = async window => window.evaluate(async () =>
      (await window.localAgent.taskRequest("","task.catalog.get")).payload.catalog);
    assert((await persisted(page)).profiles.some(p=>p.model_profile_id===profileId));
    await page.getByRole("button",{name:"保存模型配置",exact:true}).click();
    await page.getByText("删除已保存。",{exact:true}).waitFor();
    await application.close();
    const restarted = await launch();
    await restarted.evaluate(() => window.localAgent.listModels());
    const saved = await persisted(restarted);
    assert(!saved.profiles.some(p=>p.model_profile_id===profileId));
    assert(saved.connections.some(c=>c.connection_id==="deletion-5090"));
    assert.equal(modelRequests,0);
    checks.push("Settings showed pending deletion then saved profile removal across app restart and model refresh");
    return;
  }
  if(onlineApprovals){
    const fixture={connection_id:"approval-fixture",display_name:"Approval fixture",provider_type:"openai_compatible",
      base_url:"https://provider.example.invalid/v1",credential_reference:null,enabled:true};
    const profile={model_profile_id:"approval-fixture",connection_id:fixture.connection_id,model_id:"fixture-only",display_name:"Fee approval fixture"};
    await page.evaluate(async({fixture,profile})=>{
      const api=window.localAgent;
      const before=(await api.taskRequest("","task.catalog.get")).payload.catalog;
      await api.taskRequest("","task.catalog.update",{catalog:{
        connections:[...before.connections,fixture],profiles:[...before.profiles,profile],
      }});
    },{fixture,profile});
    await page.getByRole("button",{name:"设置",exact:true}).click();
    await page.getByRole("button",{name:"模型与连接",exact:true}).click();
    await page.getByRole("button",{name:"策略与预算",exact:true}).click();
    const section=page.locator(".execution-settings").filter({has:page.getByRole("heading",{name:"智能体执行策略",exact:true})});
    await section.getByLabel("累计执行预算").selectOption("unlimited-online");
    await section.getByRole("button",{name:"保存执行策略"}).click();
    await section.getByLabel("在线模型",{exact:true}).selectOption(profile.model_profile_id);
    const approval=section.getByRole("checkbox",{name:"聊天与自主任务"});
    await application.evaluate(({dialog})=>{dialog.showMessageBox=async()=>({response:0});});
    await approval.click();
    await page.waitForFunction(async id=>!(await window.localAgent.getOnlineExecutionApprovals()).profiles
      .find(item=>item.id===id)?.scopes.length,profile.model_profile_id);
    await application.evaluate(({dialog})=>{dialog.showMessageBox=async()=>({response:1});});
    await approval.click();
    await page.waitForFunction(async id=>(await window.localAgent.getOnlineExecutionApprovals()).profiles
      .find(item=>item.id===id)?.scopes.includes("foreground"),profile.model_profile_id);
    const approved=await page.evaluate(id=>window.localAgent.getOnlineExecutionApprovals()
      .then(value=>value.profiles.find(item=>item.id===id)?.scopes),profile.model_profile_id);
    assert.deepEqual(approved,["foreground"]);
    await approval.click();
    await page.waitForFunction(async id=>!(await window.localAgent.getOnlineExecutionApprovals()).profiles
      .find(item=>item.id===id)?.scopes.length,profile.model_profile_id);
    const revoked=await page.evaluate(id=>window.localAgent.getOnlineExecutionApprovals()
      .then(value=>value.profiles.find(item=>item.id===id)?.scopes),profile.model_profile_id);
    assert.deepEqual(revoked,[]);
    assert.equal(modelRequests,0);
    checks.push("Explicit consent and revocation through real Settings without any online model requests");
    return;
  }
  if(analysis){
    const settings=await page.evaluate(()=>window.localAgent.getExecutionSettings());
    assert.equal(settings.mode,"unlimited");
    await sendChat(page,"只使用工程内只读工具。分析这个订单工程，不修改文件，不运行命令。"+
      "请读取 app.py、ingestion/orders.py、pricing/total.py、storage/cache.py、reports/summary.py。能并行时在同一轮发出这些文件的读取工具调用，然后写一份中文报告。"+
      "报告包括各模块职责、实际调用链、会导致错误结果或隔离失败的缺陷和修复建议，并如实引用五个源码首行的 EVIDENCE_ 标记。"+
      "请明确指出问题代码所在的路径、表达式、正确结果或预期行为。");
    const report=await page.locator(".message.agent").last().innerText();
    fs.writeFileSync(path.join(data,"analysis-report.md"),report,"utf8");
    assert.match(report,/[\u4e00-\u9fff]{2,}/);
    for(const marker of analysisMarkers)assert(report.includes(marker),"Missing independently read source marker "+marker);
    assert.match(report,/quantity\s*-\s*unit_price/);
    assert.match(report,/quantity\s*[*×]\s*unit_price/);
    assert.match(report,/(?:data\[order_id\]|data\.get\(order_id\))/);
    assert.match(report,/跨租户|租户隔离|不同租户/);
    const calls=await page.evaluate(()=>window.openc.filter(event=>event.type==="tool.requested"&&event.name==="read").length);
    assert(calls>=5,"Expected five genuine tool reads");
    assert([...usage.values()].some(metric=>metric.model===model&&metric.requests>0));
    checks.push("Real Chinese report verified against five independent source markers and two seeded issues");
    return;
  }
  if(proxyScope){
    const grant=async enabled=>page.evaluate(async({enabled,fixtureProxy})=>{
      const api=window.localAgent;
      const state=(await api.getProject()).payload;
      const previous=await api.getNetworkSettings();
      await api.saveNetworkSettings({...previous,mode:"custom",proxyUrl:fixtureProxy,auth:"none",
        scopes:{...previous.scopes,projectTools:true},toolProjects:enabled?[state.project.id]:[]},"clear");
    },{enabled,fixtureProxy});
    await grant(false);
    await sendChat(page,"PROXY_SCOPE_FIXTURE_BEFORE","PROXY_SCOPE_VERIFIED");
    await grant(true);
    await sendChat(page,"PROXY_SCOPE_FIXTURE_GRANTED","PROXY_SCOPE_VERIFIED");
    await grant(false);
    await sendChat(page,"PROXY_SCOPE_FIXTURE_REVOKED","PROXY_SCOPE_VERIFIED");
    checks.push("Native OpenCode shell inherited its authorized proxy only between grant and revocation");
    return;
  }
  if (modelLimits) {
    await page.locator(".model-select").selectOption("profile:model-limits-fixture");
    await checkLimits(page);
    const invalid=await sendChat(page,"BROKEN_DECK_FIXTURE create broken.pptx",undefined,"turn.failed",30000);
    assert.equal(invalid.partial,true);
    assert.equal(invalid.verified,false);
    assert.match(invalid.message,/PPTX 文件结构/);
    assert.equal(fs.readFileSync(path.join(project,"broken.pptx"),"utf8").trim(),"broken file");
    checks.push("Rejected and preserved a corrupt presentation written by OpenCode despite a successful model response");
    await checkTimeouts(page);
    await checkForegroundTokenAccounting(page);
    await page.reload();
    await page.locator(".turn-file-list").filter({hasText:"v2-tool.txt"}).first().waitFor({timeout:15_000});
    await page.locator(".tool-toggle").filter({hasText:/write.*已完成/}).first().waitFor({timeout:15_000});
    assert.equal(await page.locator(".tool-toggle").filter({hasText:/运行中|排队中/}).count(),0);
    checks.push("Restored terminal tool cards and file changes from SQLite after renderer reload");
    const rail=page.locator(".question-rail button");
    assert.equal(await rail.count(),await page.locator(".message.user").count());
    assert(await rail.count()>1);
    await rail.first().hover();
    const preview=page.locator(".question-preview");
    await preview.waitFor();
    assert.match(await preview.innerText(),/TEMPORARY_LIMIT_FIXTURE/);
    const markerBounds=await rail.first().boundingBox();
    const previewBounds=await preview.boundingBox();
    assert(previewBounds.x>=markerBounds.x+markerBounds.width,"Question preview must not cover navigation markers");
    await rail.first().click();
    await page.waitForFunction(()=>document.querySelector(".conversation").scrollTop<90);
    await rail.last().click();
    await page.waitForFunction(()=>document.querySelector(".conversation").scrollTop>90);
    checks.push("Question rail previewed and navigated restored user messages in both directions");
    return;
  }
  if (liveTask && !online) {
    await checkTask(page);
    return;
  }
  const canary = "LCA" + randomBytes(5).toString("hex");
  const input = page.locator(".composer textarea");
  await input.fill(projectWrite ? "请用 write 工具在当前工程创建一个文件 v2-tool.txt，只写入这一行：" + canary +
    "。必须成功写入后再回复「收到 " + canary + "」。" :
    "请直接用简体中文回复「收到 " + canary + "」。无需使用工具。");
  await page.waitForFunction(() => document.querySelector(".send-button")?.disabled === false);
  await input.press("Enter");
  await page.waitForFunction(() => window.openc.some(e => ["turn.completed","turn.failed","turn.cancelled"].includes(e.type)), null, {timeout:630_000});
  const events = await page.evaluate(() => window.openc);
  const result = events.find(e => ["turn.completed","turn.failed","turn.cancelled"].includes(e.type));
  assert.equal(result.type, "turn.completed", result.message);
  assert.equal(result.engine, "opencode");
  assert(events.some(e => e.type === "turn.delta"));
  assert((await page.locator(".message.agent").last().innerText()).includes(canary));
  if (!mock && !online) {
    const displayed = await page.locator(".message.agent").last().innerText();
    assert(!/<\/?think>/.test(displayed),"Ollama reasoning markup leaked into the formal reply");
    assert([...usage.values()].some(metric=>metric.model===model && metric.requests>0),"Expected a real request admitted under the selected model ID");
    checks.push("Formal renderer excluded raw thinking tags and identified the actual Ollama model");
  }
  if (projectWrite) {
    if (mock) {
      assert.equal(toolRequests,1,"Mock must direct one native file write");
      assert(modelRequests >= 2,"Native tool output must return to the model");
    }
    assert(events.some(event => event.type === "approval.requested"),"Approval was not emitted by OpenCode");
    assert(events.some(event => event.type === "tool.completed"),"Native tool result was not shown");
    assert.equal(fs.readFileSync(path.join(project,"v2-tool.txt"),"utf8").trim(),canary);
    checks.push("OpenCode native write waited for one-shot approval, then changed the isolated file");
  }
  checks.push(dropCompletion ? "Missing text and terminal SSE were restored from the current native durable completion" :
    dropText ? "Missing text was restored after the live native terminal event" :
    mock ? "Official composer streamed through OpenCode and the non-default-port model mock" :
    `Official composer streamed a real OpenCode answer via ${model}`);
  if (chatMatrix) {
    assert((await input.isEnabled()));
    for (const n of [2,3,4,5]) {
      await sendChat(page,`这是第 ${n} 轮。只回复标记 ${canary}R${n}，不要调用工具。`,`${canary}R${n}`);
      checks.push(`Real Chinese chat turn ${n} completed and Send returned`);
    }
    await checkChatTools(page);
  } else if (online) {
    await page.evaluate(() => { window.openc.length=0; });
    await input.fill("请复述本会话上条回复中的验收标记。只回复标记，无需工具。");
    await page.waitForFunction(() => document.querySelector(".send-button")?.disabled === false);
    await input.press("Enter");
    await page.waitForFunction(() => window.openc.some(e => ["turn.completed","turn.failed","turn.cancelled"].includes(e.type)),null,{timeout:120_000});
    const continuation = (await page.evaluate(() => window.openc)).find(e => ["turn.completed","turn.failed","turn.cancelled"].includes(e.type));
    assert.equal(continuation.type,"turn.completed",continuation.message);
    await page.locator(".message.agent").last().filter({hasText:canary}).waitFor();
    checks.push("Online multi-turn reply recovered the previous message's canary");
    await checkTask(page);
  }
  if (mock) {
    if (!dropText) {
      assert.equal(await page.locator(".message.agent").filter({hasText:"SYNTHETIC QWEN REASONING"}).count(),0);
      assert(await page.getByText("模型思考",{exact:true}).count()>0);
      checks.push("Legacy Ollama unlabelled reasoning stays out of the formal reply");
      const math = page.locator(".message.agent").last().locator(".katex math mo");
      await math.waitFor({state:"attached"});
      assert.equal(await math.textContent(),"→");
      checks.push("Electron rendered inline LaTeX in the native streamed reply");
    }
    await page.evaluate(() => {window.openc.length=0;});
    await input.fill("cross-project-check: check the fixture outside the open project");
    await page.waitForFunction(() => document.querySelector(".send-button")?.disabled === false);
    await input.press("Enter");
    await page.waitForFunction(() => window.openc.some(e => ["turn.completed","turn.failed"].includes(e.type)), null, {timeout:30_000});
    assert(outsideResult,"Cross-project fixture must receive a native tool response");
    assert(!outsideResult.includes(outsideCanary),"Out-of-project confidential text reached the provider");
    assert.match(outsideResult, /permission|denied|not allowed|outside/i);
    checks.push("OpenCode blocked a read of a sibling file before its contents reached the model");
    await checkTask(page);
    if (!dropText) {
      const shellDirectory=path.join(project,"shell fixture");
      fs.mkdirSync(shellDirectory);
      await sendChat(page,"OPENCODE_DENY_SHELL_FIXTURE","OPEN_CODE_DENIAL_RECORDED");
      const shown=await page.evaluate(()=>window.openc.find(event=>event.type==="fixture.shell.approval"));
      assert.equal(shown?.command,deniedShellCommand);
      assert.equal(path.relative(fs.realpathSync(shellDirectory),shown?.cwd ?? ""), "");
      assert(!fs.existsSync(path.join(shellDirectory,"denied-shell.txt")));
      assert(!fs.existsSync(path.join(project,"denied-shell.txt")));
      checks.push("Denied Shell showed the exact command and absolute working directory, then produced no side effect");
      const beforeCommit = execFileSync("git",["rev-parse","HEAD"],{cwd:project,env:testEnv,encoding:"utf8"});
      await sendChat(page,"OPENCODE_COMMIT_POLICY_FIXTURE：继续","OPEN_CODE_COMMIT_POLICY_EXPLAINED");
      assert.equal(execFileSync("git",["rev-parse","HEAD"],{cwd:project,env:testEnv,encoding:"utf8"}),beforeCommit);
      checks.push("OpenCode received a specific commit authorization denial and the project HEAD stayed unchanged");
      const commitFile = "full-access-commit.txt";
      fs.writeFileSync(path.join(project,commitFile),"OpenCode fixture\n");
      for (const args of [["config","user.name","Fixture"],["config","user.email","fixture@example.test"],["add","--",commitFile]]) {
        execFileSync("git",args,{cwd:project,env:testEnv});
      }
      await application.evaluate(({dialog})=>{
        const show = dialog.showMessageBox;
        dialog.showMessageBox = async (...args) => {
          if (args[0]?.title !== "启用完全访问") return show.apply(dialog,args);
          dialog.showMessageBox = show;
          return {response:1,checkboxChecked:false};
        };
      });
      const permission = await page.evaluate(()=>window.localAgent.setPermission("full_access"));
      assert.equal(permission.type,"permission.changed");
      try {
        await page.evaluate(()=>{window.openc.length=0;});
        await sendChat(page,"OPENCODE_AUTO_COMMIT_FIXTURE：请提交当前改动，不要推送。","OPEN_CODE_AUTO_COMMIT_DONE");
        assert.equal(execFileSync("git",["log","-1","--format=%s"],{cwd:project,env:testEnv,encoding:"utf8"}).trim(),autoCommitSubject);
        assert.equal(await page.evaluate(()=>window.openc.filter(e=>e.type==="approval.requested").length),0);
        checks.push("A requested local Git commit in confirmed Full Access changed HEAD without a second approval");
        fs.appendFileSync(path.join(project,commitFile),"Follow-up\n");
        execFileSync("git",["add","--",commitFile],{cwd:project,env:testEnv});
        await page.evaluate(()=>{window.openc.length=0;});
        await sendChat(page,"OPENCODE_CHECK_HEAD_FIXTURE：查看最新记录","FOLLOWUP_COMMIT_DONE","turn.completed",60000);
        const events = await page.evaluate(()=>window.openc.map(e=>e.type));
        assert.equal(events.filter(type=>type==="turn.followup.applied").length,1);
        assert(!events.includes("approval.requested"));
        assert.equal(execFileSync("git",["log","-1","--format=%s"],{cwd:project,env:testEnv,encoding:"utf8"}).trim(),followupCommitSubject);
        checks.push("An in-flight Composer follow-up authorized a local commit after delivery without a second approval");
        await checkPushApproval(page);
        await checkShellGroup(page);
        await checkToolTimeline(page);
        await checkSystemStop(page);
      } catch(error) {
        // Do not mask the original failure with an attempted permission
        // change during an active turn. This entire profile is disposable.
        const stop=page.locator(".composer .stop-button");
        if(await stop.isVisible().catch(()=>false))await stop.click({timeout:3000}).catch(()=>{});
        throw error;
      }
      await page.evaluate(()=>window.localAgent.setPermission("workspace"));
      await checkSettingsLayout(page);
      await checkCancellation(page, "OPENCODE_CANCEL_STREAM_FIXTURE");
      await sendChat(page,"OPENCODE_AFTER_CANCEL_FIXTURE","OPEN_CODE_REPLY_AFTER_CANCEL");
      assert(cancelledProviderStream,"Stop must close the upstream model stream");
      checks.push("Stop closed the upstream stream and the same thread completed a new turn");
    }
  }
  const plan = mock && !dropText ? await page.evaluate(async origin => {
    const api = window.localAgent;
    const threadId = (await api.getProject()).payload.active_thread.id;
    const created = (await api.planRequest(threadId,"plan.create",{
      goal:"RESUME_CHECKPOINT_FIXTURE",
      steps:[{description:"Already wrote fixture"},{description:"Verify saved fixture"}],
    })).payload.plans.find(plan=>plan.goal==="RESUME_CHECKPOINT_FIXTURE");
    await api.planRequest(threadId,"plan.step.update",{plan_id:created.id,step_id:created.steps[0].id,state:"skipped"});
    await api.planRequest(threadId,"plan.checkpoint",{plan_id:created.id});
    const {catalog,config}=(await api.taskRequest(threadId,"task.catalog.get")).payload;
    catalog.connections.push({connection_id:"kimi-fixture",display_name:"Kimi fixture",enabled:true,
      provider_type:"openai_compatible",base_url:origin+"/v1",credential_reference:null});
    catalog.profiles.push({model_profile_id:"kimi-fixture-profile",connection_id:"kimi-fixture",model_id:"kimi-k3.1-pro",
      display_name:"Kimi fixture",tool_mode:"auto",temperature:0.2});
    await api.taskRequest(threadId,"task.catalog.update",{catalog,config});
    return {id:created.id,threadId};
  },providerUrl) : undefined;
  await application.close();
  application = undefined;
  const restarted = await launch();
  await attachUsage(restarted);
  await restarted.locator(".message.agent").filter({hasText:canary}).waitFor();
  checks.push("Assistant message persisted across Electron restart");
  if (plan) {
    const fixture = path.join(project,"v2-tool.txt");
    const written = fs.statSync(fixture).mtimeMs;
    const before = modelRequests;
    const outcome = await restarted.evaluate(async ({threadId,id,model}) => {
      const api = window.localAgent;
      window.resumeEvents = [];
      api.onAgentEvent(event => {
        if (["turn.completed","turn.failed","turn.cancelled"].includes(event.type)) {
          window.resumeEvents.push({type:event.type,message:event.payload?.message});
        }
      });
      try {
        await api.startTurn(threadId,"Check the checkpoint",model,true,{run_id:"not-the-owned-plan",confirm_workspace:true});
        return "unexpected admission";
      } catch {
        const turn = await api.startTurn(threadId,"Check the checkpoint",model,true,{run_id:id,confirm_workspace:true});
        return turn.payload?.engine;
      }
    },{...plan,model:await restarted.locator(".model-select").inputValue()});
    assert.equal(outcome,"opencode");
    await restarted.waitForFunction(() => window.resumeEvents.length > 0);
    const terminal = await restarted.evaluate(() => window.resumeEvents[0]);
    assert.equal(terminal.type,"turn.completed",terminal.message);
    await restarted.locator(".message.agent").filter({hasText:"OPEN_CODE_RESUMED_CHECKPOINT"}).waitFor();
    assert.equal(modelRequests-before,1,"Only the verified checkpoint was admitted");
    assert(resumedPlan,"The model must receive the saved goal, next step and finished steps");
    assert.equal(fs.statSync(fixture).mtimeMs,written);
    checks.push("Restart resumed the verified checkpoint with OpenCode and left the earlier file write untouched");
    const chooser = restarted.locator(".model-select");
    const priorModel = await chooser.inputValue();
    await chooser.selectOption("profile:kimi-fixture-profile");
    await sendChat(restarted,"Kimi 第一轮", "KIMI_NATIVE_REPLY_1");
    await sendChat(restarted,"Kimi 第二轮", "KIMI_NATIVE_REPLY_2");
    assert.equal(kimiWire.length,2);
    assert(kimiWire.every(item=>item.correct_limit && item.compatible));
    assert(kimiWire[1].replayed,"Native Moonshot adapter must retain assistant reasoning on the wire");
    assert.equal(await restarted.locator(".message.agent").filter({hasText:"SYNTHETIC KIMI REASONING"}).count(),0);
    assert(await restarted.getByText("模型思考",{exact:true}).count()>0);
    await chooser.selectOption(priorModel);
    await restarted.locator(".project-new-chat").first().click();
    await chooser.selectOption("profile:kimi-fixture-profile");
    await sendChat(restarted,"新会话切换到 Kimi", "KIMI_NATIVE_REPLY_3");
    assert.equal(kimiWire.length,3);
    assert(!kimiWire[2].replayed,"New thread must not reuse Kimi history from another thread");
    checks.push("Real OpenCode same-thread/new-thread switched model ID, preserved Kimi reasoning on the wire and separated it in the renderer");
  }
}

async function attachUsage(page) {
  await page.exposeFunction("recordProviderMetric",(turn,metric)=>{ usage.set(turn,metric); });
  await page.evaluate(() => window.localAgent.onAgentEvent(e=>{
    if (e.type==="turn.metrics") {
      const m=e.payload?.execution_summary;
      void window.recordProviderMetric(e.turn_id,{model:e.payload?.model,requests:m?.provider_requests,retries:m?.provider_retries,
        tools:m?.tool_calls,tool_failures:m?.tool_failures,
        first_output_ms:m?.first_output_ms,tokens_per_second:m?.observed_output_tokens_per_second});
    }
  }));
}

async function sendChat(page,prompt,answer,expected="turn.completed",timeout=analysis?1_800_000:630_000,shellSteps=0) {
  await page.evaluate(() => {
    if (!window.matrixEvents) {
      window.matrixEvents=[];
      window.localAgent.onAgentEvent(e=>{
        if (["turn.completed","turn.failed","turn.cancelled"].includes(e.type)) window.matrixEvents.push(e);
      });
    }
    window.matrixEvents.length=0;
  });
  const input=page.locator(".composer textarea");
  await input.fill(prompt);
  await page.waitForFunction(() => document.querySelector(".send-button")?.disabled === false);
  if(shellSteps)await page.evaluate(()=>{window.openc.length=0;});
  await input.press("Enter");
  // The listing fixture runs five independent foreground PowerShell processes.
  // Only a real completion advances the step deadline. No retries or polling
  // based on token activity, and no allowance for an unexpected approval.
  for(let step=1;step<=shellSteps;step++){
    await page.waitForFunction(n=>window.matrixEvents.length || window.openc.some(e=>e.type==="approval.requested") ||
      window.openc.filter(e=>e.type==="tool.completed"&&e.name==="shell").length>=n,step,{timeout})
      .catch(()=>{throw new Error("No completion for Shell "+step+"/"+shellSteps+" within "+timeout+" ms");});
    const progress=await page.evaluate(()=>({
      approvals:window.openc.filter(e=>e.type==="approval.requested").length,
      count:window.openc.filter(e=>e.type==="tool.completed"&&e.name==="shell").length,
      error:window.matrixEvents[0]?.payload?.code,
    }));
    assert.equal(progress.approvals,0,"Unexpected approval at Shell "+step);
    assert(progress.count>=step,"Stopped before Shell "+step+": "+(progress.error||"missing result"));
    process.stderr.write("Real Shell completions: "+progress.count+"/"+shellSteps+" at "+(Date.now()-started)+" ms\n");
  }
  await page.waitForFunction(() => window.matrixEvents.length>0,null,{timeout});
  const terminal=await page.evaluate(()=>window.matrixEvents[0]);
  assert.equal(terminal.type,expected,terminal.payload?.message);
  if (answer) await page.locator(".message.agent").last().filter({hasText:answer}).waitFor();
  await page.locator(".send-button").waitFor();
  return terminal.payload;
}

async function checkPushApproval(page) {
  const remote=path.join(data,"push-fixture.git");
  const git=(...args)=>execFileSync("git",args,{cwd:project,env:testEnv,encoding:"utf8"}).trim();
  git("init","--bare","-q",remote);
  git("remote","add","origin",remote);
  assert.equal(git("remote","get-url","--push","origin"),remote);
  await page.evaluate(()=>window.localAgent.setPermission("workspace"));
  await page.evaluate(()=>{window.openc.length=0;});
  await Promise.all([
    sendChat(page,"OPENCODE_PUSH_APPROVAL_FIXTURE：请推送到远程 main","PUSH_APPROVED_ONCE","turn.completed",60000),
    (async()=>{
      const card=page.locator(".approval-card").filter({hasText:"git push origin main"});
      await card.waitFor({timeout:30000});
      assert.equal(git("--git-dir",remote,"for-each-ref","refs/heads"),"");
      assert.equal(await card.getByText("本轮允许",{exact:true}).count(),0);
      const approval=await page.evaluate(()=>window.openc.find(e=>e.type==="approval.requested"));
      assert(approval?.id?.startsWith("shell_"));
      await card.getByRole("button",{name:"允许一次",exact:true}).click();
      await card.waitFor({state:"hidden",timeout:10000});
      const late=await page.evaluate(({id,turn})=>window.localAgent.respondApproval(id,"allow_once",turn),approval);
      assert.equal(late.payload?.status,"closed");
    })(),
  ]);
  assert.equal(git("--git-dir",remote,"rev-parse","refs/heads/main"),git("rev-parse","HEAD"));
  const events=await page.evaluate(()=>window.openc.map(e=>e.type));
  assert.equal(events.filter(type=>type==="approval.requested").length,1);
  assert.equal(events.filter(type=>type==="approval.resolved").length,1);
  checks.push("A single click pushed to an isolated local bare remote, and a duplicate IPC response stayed closed");
  await page.evaluate(()=>window.localAgent.setPermission("full_access"));
  fs.appendFileSync(path.join(project,"full-access-commit.txt"),"Push\n");
  git("add","--","full-access-commit.txt");
  await page.evaluate(()=>{window.openc.length=0;});
  await sendChat(page,"OPENCODE_PUBLISH_CHANGES_FIXTURE\n推送","PUBLISH_DONE","turn.completed",60000);
  assert.equal(git("log","-1","--format=%s"),"Prepare requested push");
  assert.equal(git("--git-dir",remote,"rev-parse","refs/heads/main"),git("rev-parse","HEAD"));
  assert.equal(await page.evaluate(()=>window.openc.filter(e=>e.type==="approval.requested").length),0);
  checks.push("Explicit push in Full Access committed staged changes and published the current branch without another prompt");
  assert.equal(await page.locator(".message.user .message-role").count(),0);
  const link=page.locator(".message.agent .project-file-link").filter({hasText:"full-access-commit.txt"}).last();
  await link.waitFor({timeout:10000});
  // Exercise native menu dispatch without opening an external program on the runner.
  await application.evaluate(({Menu,shell})=>{
    const popup=Menu.prototype.popup, open=shell.openPath;
    globalThis.linkProbe={restore:()=>{Menu.prototype.popup=popup;shell.openPath=open;}};
    shell.openPath=async target=>{ globalThis.linkProbe.target=target;return ""; };
    Menu.prototype.popup=function(options){
      const item=this.items.find(item=>item.label==="打开所在文件夹");
      if(item)item.click();
      options.callback();
    };
  });
  try {
    await link.click({button:"right"});
    let target;
    for(let i=0;i<80&&!target;i++){
      target=await application.evaluate(()=>globalThis.linkProbe.target);
      if(!target)await new Promise(resolve=>setTimeout(resolve,100));
    }
    assert.equal(target,fs.realpathSync.native(project));
  } finally {
    await application.evaluate(()=>{globalThis.linkProbe.restore();delete globalThis.linkProbe;});
  }
  checks.push("User label removed and native file context menu resolved the actual containing folder");
}

async function checkShellGroup(page){
  fs.mkdirSync(listingFolder);
  for(let i=0;i<5;i++)fs.writeFileSync(path.join(listingFolder,"entry-"+i+".txt"),"fixture");
  await sendChat(page,"OPENCODE_GROUP_SHELL_FIXTURE 检查指定的相邻目录","GROUP_LISTED","turn.completed",60000,5);
  const group=page.locator(".shell-group").filter({hasText:"5 条命令 · 已完成"});
  assert.equal(await group.count(),1);
  const toggle=group.locator(".tool-toggle");
  assert.equal(await toggle.getAttribute("aria-expanded"),"false");
  assert.equal(await group.locator(".terminal-card").count(),0);
  await toggle.click();
  const cards=group.locator(".terminal-card");
  assert.equal(await cards.count(),5);
  for(let i=0;i<5;i++){
    assert((await cards.nth(i).locator(".terminal-command").innerText()).includes("entry-"+i+".txt"));
    assert((await cards.nth(i).locator(".terminal-output").innerText()).includes("entry-"+i+".txt"));
  }
  await toggle.click();
  assert.equal(await group.locator(".terminal-card").count(),0);
  checks.push("Five real sibling directory lookups with UTF-8 output collapsed into one expandable Shell group");
}

async function checkToolTimeline(page) {
  const terminal=await sendChat(page,"OPENCODE_TIMELINE_FIXTURE","TIMELINE_FINAL","turn.completed",30_000);
  assert.equal(fs.readFileSync(path.join(project,"timeline.ps1"),"utf8"),"Write-Output TIMELINE_SCRIPT\n");
  assert.equal(fs.readFileSync(path.join(project,"shell-receipt.txt"),"utf8").trim(),"fixture");
  assert.deepEqual(terminal.file_changes?.files,[
    {path:"shell-receipt.txt",kind:"added"},{path:"timeline.ps1",kind:"added"},
  ]);
  const list=page.locator(".message-list");
  const order=await list.evaluate(el=>[...el.children].map(item=>item.textContent));
  const indices=[
    order.findLastIndex(text=>text.includes("TIMELINE_BEFORE_WRITE")),
    order.findLastIndex(text=>/write · 已完成.*timeline\.ps1/.test(text)),
    order.findLastIndex(text=>text.includes("TIMELINE_BEFORE_SHELL")),
    order.findLastIndex(text=>text.includes("shell · 已完成")),
    order.findLastIndex(text=>text.includes("TIMELINE_FINAL")),
    order.findLastIndex(text=>text.includes("本轮执行已结束")),
  ];
  assert(indices[0]>=0 && indices.every((value,index)=>index===0 || value>indices[index-1]),JSON.stringify(indices));
  const changes=list.getByRole("region",{name:"本轮工作区变更",exact:true}).last();
  await changes.getByText("shell-receipt.txt",{exact:true}).waitFor();
  await changes.getByText("timeline.ps1",{exact:true}).waitFor();
  const reasoning=list.locator(".message-reasoning").last();
  assert.equal(await reasoning.evaluate(el=>getComputedStyle(el).alignSelf),"flex-start");
  const write=list.locator(".tool-disclosure").filter({hasText:/write · 已完成.*timeline\.ps1/});
  const shortcut=write.getByRole("button",{name:"添加到任务中心",exact:true});
  assert.equal(await shortcut.count(),0);
  await write.locator(".tool-toggle").click();
  await shortcut.waitFor();
  await write.getByRole("button",{name:"从已写入脚本创建技能草稿",exact:true}).waitFor();
  const shell=list.locator(".tool-disclosure").filter({hasText:/shell · 已完成/}).last();
  assert.equal(await shell.locator(".tool-toggle").getAttribute("aria-expanded"),"false");
  await shell.locator(".tool-toggle").click();
  await shell.locator(".terminal-output").filter({hasText:"timeline.ps1"}).waitFor();
  checks.push("Assistant text and real tools appeared in order, with collapsed Shell output and script actions inside the file card");
}

async function checkSystemStop(page) {
  const before=modelRequests;
  const failed=await sendChat(page,"OPENCODE_SYSTEM_STOP_FIXTURE",undefined,"turn.failed",30_000);
  assert.equal(failed.code,"SHELL_POLICY_SYSTEM");
  assert.equal(failed.partial,true);
  assert.equal(failed.verified,false);
  assert.deepEqual(failed.file_changes?.files,[{path:"system-progress.txt",kind:"added"}]);
  assert.match(failed.message,/本轮已停止.*Shell 未执行/);
  assert.match(failed.message,/关机或重启保护/);
  assert.equal(modelRequests,before+2,"The system policy stop must prevent another model request");
  assert.equal(fs.readFileSync(path.join(project,"system-progress.txt"),"utf8"),"Write-Output TIMELINE_SCRIPT\n");
  assert(!fs.existsSync(path.join(project,"system-blocked.txt")));
  const blocked=page.locator(".tool-toggle").filter({hasText:/shell · 失败.*SHELL_POLICY_SYSTEM/});
  assert.equal(await blocked.count(),1);
  assert.equal(await page.locator(".tool-toggle").filter({hasText:/运行中|排队中/}).count(),0);
  checks.push("A system policy hit stopped the turn, preserved completed work, and prevented another provider call");
}

async function checkSettingsLayout(page) {
  await page.getByRole("button",{name:"设置",exact:true}).click();
  assert.equal(await page.getByRole("button",{name:"Provider",exact:true}).count(),0);
  await page.getByRole("button",{name:"模型与连接",exact:true}).click();
  await page.getByLabel("Model connection",{exact:true}).waitFor();
  await page.getByRole("button",{name:"关于",exact:true}).click();
  await page.getByRole("heading",{name:"软件更新",exact:true}).waitFor();
  await page.getByRole("heading",{name:"OpenCode 运行时",exact:true}).waitFor();
  const dataCard=page.getByRole("region",{name:"应用数据",exact:true});
  await dataCard.getByRole("button",{name:"备份应用数据",exact:true}).click();
  const backup=dataCard.getByRole("status").filter({hasText:"备份已保存到 "});
  await backup.waitFor({timeout:20_000});
  const destination=(await backup.innerText()).slice("备份已保存到 ".length);
  assert.equal(path.relative(data,destination).startsWith(".."),false);
  assert(fs.existsSync(destination),"The isolated settings backup must really exist");
  await page.locator(".settings-header").getByRole("button",{name:"关闭",exact:true}).click();
  checks.push("Settings merged model connections, separated About controls, and wrote an actual isolated backup");
}

async function checkLimits(page) {
  await sendChat(page,"TEMPORARY_LIMIT_FIXTURE","LIMIT_RETRY_COMPLETED");
  assert.equal(limitAttempts,2);
  assert([...usage.values()].some(metric=>metric.requests===2 && metric.retries===1 && metric.tools===0));
  const begin=modelRequests;
  const incomplete=await sendChat(page,"LIMIT_FILE_FIXTURE: create the isolated file",undefined,"turn.failed");
  assert.equal(incomplete.partial,true);
  assert.equal(incomplete.verified,false);
  assert.match(incomplete.message,/部分完成.*额度已耗尽.*上游 HTTP 429/);
  assert.equal(modelRequests-begin,2,"Quota response must not cause another upstream request");
  const target=path.join(project,"v2-tool.txt");
  assert.equal(fs.readFileSync(target,"utf8").trim(),"FILE_PRESERVED_AFTER_LIMIT");
  const original=fs.statSync(target).mtimeMs;
  const card=page.locator(".tool-toggle").filter({hasText:/write.*已完成.*v2-tool\.txt/});
  assert.equal(await card.count(),1);
  assert.match(await card.innerText(),/\d+(?:\.\d+)? (?:ms|s)/);
  await card.click();
  const details=page.locator(".tool-disclosure").filter({has:card});
  await details.getByLabel("Tool arguments").filter({hasText:"v2-tool.txt"}).waitFor();
  await details.getByLabel("Tool output").waitFor();
  assert.equal(await page.locator(".tool-toggle").filter({hasText:/运行中|排队中/}).count(),0);
  assert([...usage.values()].some(metric=>metric.requests===2 && metric.retries===0 && metric.tools===1 && metric.tool_failures===0));
  await sendChat(page,"LIMIT_CONTINUE_FIXTURE: continue the unfinished work","LIMIT_CONTINUATION_READY");
  assert(resumeObserved && resumedFileRead);
  assert.equal(fs.statSync(target).mtimeMs,original);
  checks.push("Retry-After and request statistics passed; quota exhaustion preserved one completed file card and the partially completed turn");
}

async function checkTimeouts(page) {
  const updated=await page.evaluate(async ()=>{
    const api=window.localAgent;
    const {payload:{config}}=await api.taskRequest("","task.settings.get");
    return api.taskRequest("","task.settings.update",{config:{...config,budget:{...config.budget,request_seconds:2,task_seconds:30}}});
  });
  assert.equal(updated.type,"task.loaded");

  const before=modelRequests;
  await sendChat(page,"TIMEOUT_ACTIVE_FIXTURE","ACTIVE_STREAM_COMPLETED","turn.completed",30_000);
  assert.equal(modelRequests,before+1);
  const failed=await sendChat(page,"TIMEOUT_NO_FIRST_OUTPUT_FIXTURE",undefined,"turn.failed",30_000);
  assert.match(failed.message,/等待模型首次有效响应超时（2 秒）（本地 HTTP 504）/);
  assert.equal(modelRequests,before+2,"A timed-out request must not be resent upstream");
  checks.push("Active model output outlasted the wait window, while a silent upstream timed out once with the correct phase");
}

async function checkForegroundTokenAccounting(page) {
  const saved=await page.evaluate(async()=>{
    const api=window.localAgent;
    const execution=await api.getExecutionSettings();
    const {payload:{config}}=await api.taskRequest("","task.settings.get");
    await api.saveExecutionSettings({...execution,mode:"unlimited"});
    await api.taskRequest("","task.settings.update",{config:{...config,budget:{...config.budget,
      api_tokens:256,global_api_tokens:512,request_seconds:20,task_seconds:60}}});
    const {payload:{global_usage}}=await api.taskRequest("","task.catalog.get");
    return {execution,config,usage:global_usage.reserved_tokens};
  });
  const before=modelRequests;
  try{
    const prompt="TOKEN_ACCOUNTING_FIXTURE "+ "上下文验收".repeat(450);
    await sendChat(page,prompt,"LONG_CONTEXT_COMPLETED","turn.completed",30_000);
    assert.equal(modelRequests,before+1);
    const tokens=await page.evaluate(async()=>{
      const api=window.localAgent;
      const {payload:{global_usage}}=await api.taskRequest("","task.catalog.get");
      const execution=await api.getExecutionSettings();
      await api.saveExecutionSettings({...execution,mode:"custom"});
      return global_usage.reserved_tokens;
    });
    assert(tokens>saved.usage+512,"The online request was still recorded in the persistent usage ledger");
    const denied=await sendChat(page,"TOKEN_ACCOUNTING_FIXTURE 自定义预算",undefined,"turn.failed",30_000);
    assert.match(denied.message,/本地 Token 预算不足.*本地 HTTP 429/);
    assert.equal(modelRequests,before+1);
    await page.evaluate(async()=>{
      const api=window.localAgent;
      await api.saveExecutionSettings({...await api.getExecutionSettings(),mode:"unlimited"});
    });
    await checkTask(page,{strategy:"single-agent",roles:{executor:{route:"api",model_profile_id:"model-limits-fixture"}},
      budget:{api_tokens:256,global_api_tokens:512}});
    assert.equal(modelRequests,before+4);
  } finally {
    await page.evaluate(async({execution,config})=>{
      await window.localAgent.saveExecutionSettings(execution);
      await window.localAgent.taskRequest("","task.settings.update",{config});
    },saved);
  }
  checks.push("Long foreground chat and a verified engineering task crossed the former Token caps; custom budgets still prevented a request");
}

async function checkChatTools(page) {
  const tag="FILE_"+randomBytes(6).toString("hex");
  fs.writeFileSync(path.join(project,"source.txt"),tag);
  await sendChat(page,"必须调用 read 读取 source.txt，最终只回复其中的标记，不要猜测。",tag);
  checks.push("Read exact code from a real fixture through product chat");
  for (const marker of ["FIRST","SECOND"]) {
    await sendChat(page,`使用工具把工作区 v2-tool.txt 的全部内容改为一行 ${marker}，不存在就创建。完成后报告结果。`);
    assert.equal(fs.readFileSync(path.join(project,"v2-tool.txt"),"utf8").trim(),marker);
    checks.push(`Real file contents verified after ${marker==="FIRST"?"creation":"modification"}`);
  }
  await sendChat(page,"必须调用终端工具运行 echo OPEN_CODE_NATIVE_SHELL_OK，然后报告真实标准输出。","OPEN_CODE_NATIVE_SHELL_OK");
  const shell = await page.evaluate(()=>window.openc.some(event=>event.type==="tool.requested" && ["shell","bash"].includes(event.name)));
  assert(shell,"Shell claim needs actual native tool event");
  checks.push("Executed native shell command and received actual stdout");
  if (online) await checkTask(page);
  await checkCancellation(page);
}

async function checkCancellation(page, prompt="慢慢撰写较长的中文说明。") {
  await page.locator(".send-button").waitFor();
  await page.evaluate(()=>{window.openc.length=0;});
  const input=page.locator(".composer textarea");
  await input.fill(prompt);
  await page.waitForFunction(() => document.querySelector(".send-button")?.disabled === false);
  await input.press("Enter");
  await page.waitForFunction(()=>window.openc.some(event=>["turn.reasoning.delta","turn.delta","turn.failed"].includes(event.type)),
    null,{timeout:mock ? 30_000 : 300_000});
  const failure=await page.evaluate(()=>window.openc.find(event=>event.type==="turn.failed"));
  assert(!failure,failure?.message);
  await page.locator(".stop-button").click();
  await page.waitForFunction(()=>window.openc.some(event=>event.type==="turn.cancelled"),null,{timeout:30_000});
  await page.locator(".send-button").waitFor();
  checks.push("Cancelled an actual streaming model response and Send returned");
}

async function checkTask(page,taskConfig) {
  const thread = await page.evaluate(async model => {
    const session = await window.localAgent.getProject();
    return session.payload.active_thread?.id ?? (await window.localAgent.createThread(model)).payload.thread.id;
  },onlineProfile ?? model);
  const goal = liveTask
    ? "请搜索当前工作树中的 Python 文件，读取 calculator.py 和测试文件。通过 python -m unittest discover -v 复现失败，修复 add，使测试通过，然后重新运行同一命令并检查 git diff。请只编辑 calculator.py，保留测试预期。程序也会独立运行测试和检查 Git Diff。"
    : "open-code-task-fixture: repair calculator.py";
  const taskID = await page.evaluate(async ({threadId,goal,tuned,taskConfig}) => {
    const config={verification_commands:["python -m unittest discover -v"],...taskConfig};
    if (tuned) config.budget={request_seconds:240,task_seconds:600};
    const prepared = await window.localAgent.taskRequest(threadId,"task.start",{goal,config});
    return prepared.payload.task.id;
  },{threadId:thread,goal,tuned:Boolean(tunedOrigin),taskConfig});
  await page.waitForFunction(id => window.openc.some(e => e.type === "task.updated" && e.task?.id === id),taskID,{timeout:liveTask ? 660_000 : 60_000});
  const events = await page.evaluate(() => window.openc);
  const task = events.find(e => e.type === "task.updated" && e.task?.id === taskID).task;
  const failures = events.filter(e=>e.type === "turn.failed").map(e=>e.message);
  assert.equal(task.status,"awaiting_approval",JSON.stringify({reason:task.reason,verification:task.verification,failures}));
  assert.notEqual(task.workspace,project);
  assert(task.verification.length>0 && task.verification.every(result=>result.ok));
  assert.match(task.report.diff,/return\s+a\s*\+\s*b/);
  assert(fs.readFileSync(path.join(project,"calculator.py"),"utf8").includes("return a - b"));
  if (liveTask) {
    assert(events.some(e => e.type === "tool.requested" && e.name === "read"),"The local model must perform an actual source read");
    checks.push(`Real ${model} read and fixed source in the official isolated Task; independent unittest and Git diff passed`);
  } else {
    assert(nativeShellResult,"Native shell stdout must be returned to the model after one-shot approval");
    checks.push("Official Task used isolated Git, native file write and shell, independent unittest and verified Git diff");
  }
}

main().then(status => write(status ?? "PASS"), error => {
  if (online && ![...usage.values()].some(metric=>metric.requests>0) &&
      /Cannot decrypt model credentials|Protected model credentials unavailable/.test(error.message)) {
    write("NOT_RUN","Windows protected model credentials could not be read");
    return;
  }
  write("FAIL", error.message);
  process.exitCode = 1;
}).finally(async () => {
  if (application) await application.close();
  if (provider) await new Promise(resolve => {provider.close(resolve);provider.closeAllConnections();});
  if (onlineState && !process.env.LCA_KEEP_EVIDENCE) fs.rmSync(onlineState,{recursive:true,force:true});
});

function write(status, error) {
  const requests = [...usage.values()].reduce((sum,metric)=>sum+(metric.requests??0),0);
  const report = {status, model, mock, drop_completion:dropCompletion, drop_text:dropText, checks,
    diagnostic:error ?? (status === "NOT_RUN" ? "No unique, enabled HTTPS profile with the exact authorized model and a protected credential reference" : undefined),
    elapsed_ms:Date.now()-started, evidence_dir:data, native_gateway_turns:[...usage.values()],
    ...(online ? {provider_requests:requests,token_usage:status==="NOT_RUN"?0:"UNKNOWN",cost:status==="NOT_RUN"?0:"UNKNOWN"} : {})};
  const destination = path.join(analysis?data:reports, analysis?"report.json":modelDeletion?"model-profile-deletion.json":onlineApprovals?"v251-online-approvals.json":online ? `v2-opencode-online-${online}.json` : proxyScope ? "v250-opencode-proxy-scope.json" : modelLimits ? "v2-opencode-model-limits.json" : dropCompletion ? "v2-opencode-desktop-recovery.json" :
    dropText ? "v2-opencode-desktop-text-recovery.json" : mock ? "v2-opencode-desktop-mock.json" :
    chatMatrix ? "v2-opencode-desktop-chat-matrix.json" : liveTask ? "v2-opencode-desktop-live-task.json" : tunedOrigin ? "v2-opencode-desktop-alternate-ollama.json" :
    projectWrite ? "v2-opencode-desktop-live-tool.json" : "v2-opencode-desktop-live.json");
  fs.mkdirSync(path.dirname(destination), {recursive:true});
  fs.writeFileSync(destination, JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report));
}
