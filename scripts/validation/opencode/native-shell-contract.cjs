// S0 diagnostic only: real pinned Windows runtime, isolated workspace, local mock.
// No user configuration, credentials, external model, or dangerous command.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const http = require("node:http");
const {spawn} = require("node:child_process");
const {confirmedHostExit}=require("../../../desktop/electron/hostReceipt.js");
const fingerprint = value => typeof value === "string" && value.length ? crypto.createHash("sha256").update(value).digest("hex") : undefined;

const safeKeys = value => Object.keys(value && typeof value === "object" ? value : {}).filter(key=>/^[A-Za-z0-9_-]{1,80}$/.test(key)).slice(0,80);

// Correlation is diagnostic only. Tool.Called input is prior to tool hooks and
// cwd normalization; even an exact source tuple is not proof of final execution.
function inspectCorrelation(ask, events, expected) {
  const source=ask.source;
  const candidates=events.filter(e=>e.type==="session.tool.called" && e.data?.sessionID===expected.session);
  const matched=source?.type==="tool" && typeof source.messageID==="string" && typeof source.id==="string" ?
    candidates.filter(e=>e.data.assistantMessageID===source.messageID && e.data.id===source.id) : [];
  const input=matched.length===1?matched[0].data.input:undefined;
  return {candidateCount:candidates.length, sourceTuplePresent:!!(source?.type==="tool" && source.messageID && source.id),
    exactSourceMatches:matched.length, inputFields:safeKeys(input), toolFields:matched.length===1?safeKeys(matched[0].data):[],
    candidateToolFields:[...new Set(candidates.flatMap(e=>safeKeys(e.data)))],
    candidateInputFields:[...new Set(candidates.flatMap(e=>safeKeys(e.data.input)))],
    inputCommandExact:input?.command===expected.command, inputCwdExact:typeof input?.workdir==="string" &&
      path.isAbsolute(input.workdir) && path.relative(expected.cwd,input.workdir)==="",
    finalInvocationVerified:false};
}

function inspectAsk(data, expected) {
  const metadata = data.metadata ?? {};
  // Do not equate a permission glob/pattern with an executable command.
  const input = metadata.input ?? metadata;
  const inputPrefix=metadata.input!=null?"metadata.input":"metadata";
  const cwdKey=["cwd","workdir","workingDirectory"].find(key=>input[key]!=null);
  const cwd = cwdKey ? input[cwdKey] : undefined;
  const identityFields=[["callID",data.callID],["toolCallID",data.toolCallID],["metadata.callID",metadata.callID],
    ["metadata.toolCallID",metadata.toolCallID],["source.callID",data.source?.callID],["source.id",data.source?.type==="tool"&&typeof data.source.messageID==="string"&&data.source.messageID?data.source.id:undefined]];
  const identityField=identityFields.find(([,value])=>value!=null);
  const identity=identityField?.[1];
  const request = data.requestID ?? data.requestId ?? data.id;
  return {
    action: ["shell","bash"].includes(data.action ?? data.permission) ? (data.action ?? data.permission) : "unexpected",
    commandExact: input.command === expected.command,
    cwdExact: typeof cwd === "string" && path.isAbsolute(cwd) && path.relative(expected.cwd,cwd)==="",
    fieldSources:{command:input.command!=null?inputPrefix+".command":null,cwd:cwdKey?inputPrefix+"."+cwdKey:null,
      session:data.sessionID!=null?"sessionID":null,request:["requestID","requestId","id"].find(key=>data[key]!=null)??null,
      operation:identityField?.[0]??null},
    cwdAbsolute: typeof cwd === "string" && path.isAbsolute(cwd),
    sessionExact: data.sessionID === expected.session,
    operationIdentity: typeof identity === "string" && identity.length > 0,
    requestIdentity: typeof request === "string" && request.length > 0,
    operationId:fingerprint(identityField?.[0]==="source.id"?JSON.stringify([data.sessionID,data.source.messageID,identity]):identity),
    fields: safeKeys(data), metadataFields: safeKeys(metadata), inputFields: safeKeys(input), sourceFields: safeKeys(data.source)
  };
}
module.exports = {inspectAsk,inspectCorrelation};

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
  const report = {runtime:lock.version, platform:process.platform, result:"BLOCKED", workspace:"isolated-fixture", checks:[]};
  const hostReceipt=path.join(folder,"host-receipt.json");
  const hostToken=crypto.randomBytes(16).toString("hex");
  const reportFile=process.env.LCA_P0_CONTRACT_REPORT || path.join(folder,"contract-report.json");
  let child, provider, origin, reader, hostClosed=false;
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
    const repo=path.resolve(__dirname,"../../..");
    const python=process.env.LCA_P0_PYTHON || path.join(repo,".venv","Scripts","python.exe");
    // The native probe also uses the real Job owner. Do not kill by a stale PID.
    child=spawn(python,["-m","agent.tools.opencode_host","--binary",binary,"--cwd",workspace,
      "--receipt",hostReceipt,"--token",hostToken,"--owner-pid",String(process.pid)],{cwd:repo,env,windowsHide:true,stdio:["pipe","pipe","pipe"]});
    child.once("close",()=>{hostClosed=true;});
    child.stdin.on("error",()=>{});
    child.on("error",()=>abort.abort());child.stderr.resume();
    let stdout="";child.stdout.on("data",chunk=>{stdout=(stdout+chunk).slice(-4096);});
    for(let i=0;i<300&&!origin;i++){abort.signal.throwIfAborted();origin=stdout.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];if(!origin)await pause(100);}
    assert(origin,"native startup");
    const headers={authorization:"Basic "+Buffer.from("opencode:"+password).toString("base64"),"content-type":"application/json"};
    const api=async(route,method="GET",body)=>{const r=await fetch(origin+route,{method,headers,body:body===undefined?undefined:JSON.stringify(body),signal:timeout(),redirect:"error"});assert(r.ok,route+" HTTP "+r.status);if(route.endsWith("/prompt")){await r.body?.cancel();return;}const text=await r.text();return text?JSON.parse(text):undefined;};
    const info=await api("/api/info");
    assert([lock.version,lock.version.slice(1),"opencode "+lock.version].includes(info.version));
    report.apiVersion=info.version;
    report.apiVersionVerified=true;
    const events=await fetch(origin+"/api/event",{headers,signal:abort.signal});assert(events.ok);
    reader=events.body.getReader();
    const queued=[];
    let observed=[];
    const consume=(async()=>{let buffer="";const decoder=new TextDecoder();while(true){const {done,value}=await reader.read();if(done)break;buffer+=decoder.decode(value,{stream:true}).replace(/\r/g,"");let end;while((end=buffer.indexOf("\n\n"))>=0){const frame=buffer.slice(0,end);buffer=buffer.slice(end+2);const text=frame.split("\n").filter(l=>l.startsWith("data:")).map(l=>l.slice(5).trim()).join("\n");if(text){const event=JSON.parse(text);queued.push(event);if(observed.length<5000)observed.push(event);}}}})();
    void consume.catch(()=>abort.abort());
    const next=async predicate=>{for(;;){abort.signal.throwIfAborted();const i=queued.findIndex(predicate);if(i>=0)return queued.splice(i,1)[0];await pause(50);}};
    const names=["marker-denied.txt","marker-approved.txt","marker-approved.txt"];
    for(promptIndex=0;promptIndex<commands.length;promptIndex++){
      if(promptIndex===2)fs.unlinkSync(path.join(workspace,names[1]));
      const permissions=[{action:"*",resource:"*",effect:"deny"},{action:"shell",resource:"*",effect:"ask"},{action:"bash",resource:"*",effect:"ask"}];
      // Same native session for first two and third requests: once must not persist.
      if(promptIndex===0){
        const created=await api("/api/session","POST",{title:"Shell contract fixture",location:{directory:workspace},permissions});
        report.session=created.data.id;assert(typeof report.session==="string" && report.session.length>0);
        await api("/api/session/"+report.session+"/model","POST",{model:{id:model,providerID:"lca-contract"}});
      }
      const route="/api/session/"+report.session;
      observed=[];
      const pending=api(route+"/prompt","POST",{text:"Run fixture command "+promptIndex,id:"msg_contract_"+crypto.randomBytes(12).toString("hex")});
      void pending.catch(()=>abort.abort());
      const ask=await next(e=>e.data?.sessionID===report.session&&["permission.asked","session.permission.asked","permission.request"].includes(e.type));
      const expected={command:commands[promptIndex],cwd:workspace,session:report.session};
      const evidence=inspectAsk(ask.data,expected);
      const requestId=ask.data.requestID??ask.data.requestId??ask.data.id;
      // Query the same pending permission before replying, never infer a
      // command from resources or unrelated chronological events.
      let pendingRecord,pendingStatus=null;
      try{if(evidence.requestIdentity){pendingRecord=(await api(route+"/permission/"+encodeURIComponent(requestId),"GET"))?.data;pendingStatus=200;}}
      catch(error){pendingStatus=Number(String(error.message).match(/HTTP (\d{3})$/)?.[1])||null;}
      evidence.envelopeFields=safeKeys(ask);
      evidence.pendingPermission={httpStatus:pendingStatus,fields:safeKeys(pendingRecord),metadataFields:safeKeys(pendingRecord?.metadata),
        sourceFields:safeKeys(pendingRecord?.source),sameRequest:!!pendingRecord&&evidence.requestIdentity&&pendingRecord.id===requestId&&pendingRecord.sessionID===report.session};
      if(evidence.pendingPermission.sameRequest){
        const probe=inspectAsk(pendingRecord,expected);
        Object.assign(evidence.pendingPermission,{commandExact:probe.commandExact,cwdExact:probe.cwdExact,operationIdentity:probe.operationIdentity});
      }
      evidence.correlation=inspectCorrelation(evidence.pendingPermission.sameRequest?
        pendingRecord:ask.data,observed.includes(ask)?observed.slice(0,observed.indexOf(ask)):[],expected);
      const target=path.join(workspace,names[promptIndex]);
      await pause(250);
      evidence.preExecution=!fs.existsSync(target);
      const previous=report.checks.slice();
      const once=promptIndex===1;
      // Record partial evidence before any assertion or reply can fail.
      const row={decision:once?"once":"reject",eventType:ask.type,expectedCommand:commands[promptIndex],expectedCwd:"isolated-fixture",requestId:fingerprint(requestId),...evidence,effect:null};
      report.checks.push(row);
      assert(evidence.preExecution,"marker appeared before approval");
      assert(typeof requestId==="string" && requestId.length>0,"permission request identity");
      assert(["shell","bash"].includes(evidence.action),"unexpected native action");
      assert(!previous.some(c=>c.requestId===fingerprint(requestId)),"duplicate native permission identity");
      if(evidence.operationId)assert(!previous.some(c=>c.operationId===evidence.operationId),"duplicate tool operation identity");
      await api(route+"/permission/"+encodeURIComponent(requestId)+"/reply","POST",{decision:once?"once":"reject"});
      await pending;
      await next(e=>e.data?.sessionID===report.session&&/^session\.execution\.(succeeded|failed|interrupted)$/.test(e.type));
      row.effect=fs.existsSync(target)===once;
      assert(row.effect,"marker effect mismatch");
    }
    report.result=report.checks.length===3&&report.checks.every(c=>c.commandExact&&c.cwdExact&&c.sessionExact&&c.operationIdentity&&c.requestIdentity&&c.preExecution&&c.effect)?"PASS":"BLOCKED";
  } catch(error){report.error=String(error.message??error);}
  finally {
    clearTimeout(deadline);abort.abort();await reader?.cancel().catch(()=>{});
    if(child?.pid&&!hostClosed){
      child.stdin.end();
      for(let i=0;i<450&&!hostClosed;i++)await pause(100);
    }
    provider?.closeAllConnections();provider?.close();
    let receipt;
    try{receipt=JSON.parse(fs.readFileSync(hostReceipt,"utf8"));}catch{}
    const clean=!!child&&hostClosed&&child.exitCode===0&&confirmedHostExit(receipt,hostToken,child.pid,process.pid);
    report.cleanup={confirmed:clean,hostExitCode:child?.exitCode??null,activeProcesses:receipt?.active_processes??null,state:receipt?.state??"missing",identityVerified:receipt?receipt.identity_verified===true:null,launcherMatches:receipt&&child?.pid?receipt.launcher_pid===child.pid:null,hostDiffersFromLauncher:receipt?.host_pid&&receipt?.launcher_pid?receipt.host_pid!==receipt.launcher_pid:null,launcherClosed:hostClosed,chainLength:receipt?.identity_chain?.length??null,jobState:receipt?.job_state??null};
    if(!clean){
      report.result="BLOCKED";
      // Kill only the child handle we started, not an arbitrary process tree.
      // Job kill-on-close is a fallback, not an exit receipt.
      if(child&&child.exitCode===null&&child.signalCode===null)child.kill();
    }
    if(report.session)report.session=fingerprint(report.session);
    fs.writeFileSync(reportFile,JSON.stringify(report,null,2));
    console.log(JSON.stringify(report,null,2));process.exitCode=report.result==="PASS"?0:1;
  }
}
if(require.main===module)main().catch(error=>{console.error(error.message);process.exitCode=1;});
