// S0 diagnostic only: real pinned Windows runtime, isolated workspace, local mock.
// No user configuration, credentials, external model, or dangerous command.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const http = require("node:http");
const {spawn, spawnSync} = require("node:child_process");

function inspectAsk(data, expected) {
  const metadata = data.metadata ?? {};
  // Do not equate a permission glob/pattern with an executable command.
  const input = metadata.input ?? metadata;
  const cwd = input.cwd ?? input.workdir ?? input.workingDirectory;
  const identity = data.callID ?? data.toolCallID ?? metadata.callID ?? metadata.toolCallID ?? data.source?.callID;
  return {
    action: data.action ?? data.permission,
    commandExact: input.command === expected.command,
    cwdExact: typeof cwd === "string" && path.resolve(cwd) === path.resolve(expected.cwd),
    sessionExact: data.sessionID === expected.session,
    operationIdentity: typeof identity === "string" && identity.length > 0,
    requestIdentity: typeof (data.requestID ?? data.requestId ?? data.id) === "string",
    operationId:typeof identity === "string" ? identity : undefined,
    fields: Object.keys(data), metadataFields: Object.keys(metadata), inputFields: Object.keys(input)
  };
}
module.exports = {inspectAsk};

async function main() {
  assert.equal(process.platform, "win32", "Windows native contract not tested on this platform");
  const lock = require("./version-lock.json");
  const binary = path.resolve(process.argv[2] ?? "build/opencode-runtime/opencode.exe");
  assert.equal(crypto.createHash("sha256").update(fs.readFileSync(binary)).digest("hex"), lock.executable_sha256);
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "lca-shell-contract-"));
  const workspace = path.join(folder, "workspace");
  fs.mkdirSync(workspace);
  const password = crypto.randomBytes(32).toString("hex");
  const token = crypto.randomBytes(32).toString("hex");
  const model = "contract-fixture";
  const report = {runtime:lock.version, platform:process.platform, result:"BLOCKED", workspace, checks:[]};
  let child, provider, origin, reader;
  const abort = new AbortController();
  const deadline = setTimeout(()=>abort.abort(), 120000);
  const pause = ms => new Promise(resolve=>setTimeout(resolve,ms));
  let promptIndex = 0;
  const commands = ["echo first > marker-denied.txt","echo second > marker-approved.txt","echo second > marker-approved.txt"];
  const timeout = () => AbortSignal.any([abort.signal,AbortSignal.timeout(15000)]);
  try {
    provider = http.createServer(async (req,res)=>{
      if(req.url!=="/v1/chat/completions" || req.headers.authorization!=="Bearer "+token){res.writeHead(401).end();return;}
      try {
        const chunks=[]; let size=0;
        for await(const chunk of req){size+=chunk.length;if(size>1024*1024){res.writeHead(413).end();return;}chunks.push(chunk);}
        const body=JSON.parse(Buffer.concat(chunks).toString());
        const delta=(d,finish_reason=null)=>"data: "+JSON.stringify({id:"contract",object:"chat.completion.chunk",model,choices:[{index:0,delta:d,finish_reason}]})+"\n\n";
        const lastUser=body.messages.findLastIndex(m=>m.role==="user");
        res.writeHead(200,{"content-type":"text/event-stream"});
        if(body.messages.slice(lastUser+1).some(m=>m.role==="tool" || m.tool_calls?.length)){
          res.end(delta({role:"assistant",content:"fixture finished"},"stop")+"data: [DONE]\n\n");return;
        }
        const tool=body.tools?.find(t=>["shell","bash"].includes(t.function?.name))?.function;
        if(!tool||promptIndex>=commands.length){res.end(delta({role:"assistant",content:"no shell"},"stop")+"data: [DONE]\n\n");return;}
        const args={command:commands[promptIndex]};
        const props=tool.parameters?.properties??{};
        if(props.description)args.description="Write isolated contract marker";
        for(const key of ["cwd","workdir","workingDirectory"])if(props[key])args[key]=workspace;
        if(props.timeout)args.timeout=10000;
        res.end(delta({role:"assistant",tool_calls:[{index:0,id:"call_contract_"+promptIndex,type:"function",function:{name:tool.name,arguments:JSON.stringify(args)}}]})+delta({},"tool_calls")+"data: [DONE]\n\n");
      } catch {res.destroy();}
    });
    await new Promise((resolve,reject)=>{provider.once("error",reject);provider.listen(0,"127.0.0.1",resolve);});
    const config={policies:[{action:"provider.use",resource:"*",effect:"deny"},{action:"provider.use",resource:"lca-contract",effect:"allow"}],model:"lca-contract/"+model,providers:{"lca-contract":{package:"@opencode/ai/providers/openai-compatible",settings:{baseURL:"http://127.0.0.1:"+provider.address().port+"/v1",apiKey:token},models:{[model]:{name:model,capabilities:{tools:true},limit:{context:8192,output:512}}}}}};
    const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>/^(SystemRoot|WINDIR|PATH|TEMP|TMP|COMSPEC|PATHEXT|USERPROFILE|LOCALAPPDATA|APPDATA|ProgramFiles(?:\(x86\))?)$/i.test(k)));
    Object.assign(env,{OPENCODE_TEST_HOME:folder,OPENCODE_CONFIG_DIR:path.join(folder,"config"),XDG_CONFIG_HOME:path.join(folder,"config"),XDG_DATA_HOME:path.join(folder,"data"),XDG_CACHE_HOME:path.join(folder,"cache"),XDG_STATE_HOME:path.join(folder,"state"),OPENCODE_PASSWORD:password,OPENCODE_DISABLE_MODELS_FETCH:"1",OPENCODE_DISABLE_PROJECT_CONFIG:"1",OPENCODE_DISABLE_CLAUDE_CODE:"1",OPENCODE_CONFIG_CONTENT:JSON.stringify(config)});
    child=spawn(binary,["serve","--hostname","127.0.0.1","--port","0"],{cwd:workspace,env,windowsHide:true,stdio:["ignore","pipe","pipe"]});
    child.on("error",()=>abort.abort());child.stderr.resume();
    let stdout="";child.stdout.on("data",chunk=>{stdout=(stdout+chunk).slice(-4096);});
    for(let i=0;i<300&&!origin;i++){abort.signal.throwIfAborted();origin=stdout.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];if(!origin)await pause(100);}
    assert(origin,"native startup");
    const headers={authorization:"Basic "+Buffer.from("opencode:"+password).toString("base64"),"content-type":"application/json"};
    const api=async(route,method="GET",body)=>{const r=await fetch(origin+route,{method,headers,body:body===undefined?undefined:JSON.stringify(body),signal:timeout(),redirect:"error"});assert(r.ok,route+" HTTP "+r.status);if(route.endsWith("/prompt")){await r.body?.cancel();return;}const text=await r.text();return text?JSON.parse(text):undefined;};
    const info=await api("/api/info");
    assert([lock.version,lock.version.slice(1),"opencode "+lock.version].includes(info.version));
    const events=await fetch(origin+"/api/event",{headers,signal:abort.signal});assert(events.ok);
    reader=events.body.getReader();
    const queued=[];
    const consume=(async()=>{let buffer="";const decoder=new TextDecoder();while(true){const {done,value}=await reader.read();if(done)break;buffer+=decoder.decode(value,{stream:true}).replace(/\r/g,"");let end;while((end=buffer.indexOf("\n\n"))>=0){const frame=buffer.slice(0,end);buffer=buffer.slice(end+2);const text=frame.split("\n").filter(l=>l.startsWith("data:")).map(l=>l.slice(5).trim()).join("\n");if(text)queued.push(JSON.parse(text));}}})();
    void consume.catch(()=>abort.abort());
    const next=async predicate=>{for(;;){abort.signal.throwIfAborted();const i=queued.findIndex(predicate);if(i>=0)return queued.splice(i,1)[0];await pause(50);}};
    const names=["marker-denied.txt","marker-approved.txt","marker-approved.txt"];
    for(promptIndex=0;promptIndex<commands.length;promptIndex++){
      if(promptIndex===2)fs.unlinkSync(path.join(workspace,names[1]));
      const permissions=[{action:"*",resource:"*",effect:"deny"},{action:"shell",resource:"*",effect:"ask"},{action:"bash",resource:"*",effect:"ask"}];
      // Same native session for first two and third requests: once must not persist.
      if(promptIndex===0){
        const created=await api("/api/session","POST",{title:"Shell contract fixture",location:{directory:workspace},permissions});
        report.session=created.data.id;assert(report.session);
        await api("/api/session/"+report.session+"/model","POST",{model:{id:model,providerID:"lca-contract"}});
      }
      const route="/api/session/"+report.session;
      const pending=api(route+"/prompt","POST",{text:"Run fixture command "+promptIndex,id:"msg_contract_"+crypto.randomBytes(12).toString("hex")});
      void pending.catch(()=>abort.abort());
      const ask=await next(e=>e.data?.sessionID===report.session&&["permission.asked","session.permission.asked","permission.request"].includes(e.type));
      const evidence=inspectAsk(ask.data,{command:commands[promptIndex],cwd:workspace,session:report.session});
      const requestId=ask.data.requestID??ask.data.requestId??ask.data.id;
      const target=path.join(workspace,names[promptIndex]);
      await pause(250);
      evidence.preExecution=!fs.existsSync(target);
      assert(evidence.preExecution,"marker appeared before approval");
      assert(requestId,"permission request identity");
      assert(["shell","bash"].includes(evidence.action),"unexpected native action");
      assert(!report.checks.some(c=>c.requestId===requestId),"duplicate native permission identity");
      if(evidence.operationId)assert(!report.checks.some(c=>c.operationId===evidence.operationId),"duplicate tool operation identity");
      const once=promptIndex===1;
      await api(route+"/permission/"+encodeURIComponent(requestId)+"/reply","POST",{decision:once?"once":"reject"});
      await pending;
      await next(e=>e.data?.sessionID===report.session&&/^session\.execution\.(succeeded|failed|interrupted)$/.test(e.type));
      evidence.effect=fs.existsSync(target)===once;
      report.checks.push({decision:once?"once":"reject",requestId,...evidence});
      assert(evidence.effect,"marker effect mismatch");
    }
    report.result=report.checks.every(c=>c.commandExact&&c.cwdExact&&c.sessionExact&&c.operationIdentity&&c.requestIdentity&&c.preExecution&&c.effect)?"PASS":"BLOCKED";
  } catch(error){report.error=String(error.message??error);}
  finally {
    clearTimeout(deadline);abort.abort();await reader?.cancel().catch(()=>{});
    if(child?.pid&&child.exitCode===null&&child.signalCode===null){
      spawnSync(path.join(process.env.SystemRoot??"C:\\Windows","System32","taskkill.exe"),["/PID",String(child.pid),"/T","/F"],{windowsHide:true,stdio:"ignore",timeout:8000});
      for(let i=0;i<50&&child.exitCode===null&&child.signalCode===null;i++)await pause(100);
    }
    provider?.closeAllConnections();provider?.close();
    if(child&&child.exitCode===null&&child.signalCode===null)report.result="BLOCKED";
    fs.writeFileSync(path.join(folder,"contract-report.json"),JSON.stringify(report,null,2));
    console.log(JSON.stringify(report,null,2));process.exitCode=report.result==="PASS"?0:1;
  }
}
if(require.main===module)main().catch(error=>{console.error(error.message);process.exitCode=1;});
