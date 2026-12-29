// S0-B isolated native runtime proof. Linux is diagnostic; Windows executes
// the same probe through the production-owned OpenCode Host. No live model.
const assert=require("node:assert/strict");
const fs=require("node:fs");
const os=require("node:os");
const path=require("node:path");
const http=require("node:http");
const crypto=require("node:crypto");
const {spawn,execFileSync}=require("node:child_process");
const {confirmedHostExit}=require("../../../desktop/electron/hostReceipt.js");
const lock=require("../opencode/version-lock.json");
const repo=path.resolve(__dirname,"../../..");
const linuxHash="50503d24577fa4117a7c95ee85b2cd679606a87eacf20ca54ed5db5c9e1cf895";
const sha=file=>crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
const pause=ms=>new Promise(r=>setTimeout(r,ms));
const token=()=>crypto.randomBytes(32).toString("hex");
const win=process.platform==="win32";
let phase="startup";
const report={schema:1,platform:process.platform,runtime:lock.version,checks:{},result:"BLOCKED",productionReady:false};
const binary=path.resolve(process.argv[2]||"build/opencode-runtime/opencode.exe");
const python=process.env.LCA_P0_PYTHON|| (win?path.join(repo,".venv","Scripts","python.exe"):"python3");
const folder=fs.mkdtempSync(path.join(os.tmpdir(),"lca-s0b-"));
const safeEnv=Object.fromEntries(Object.entries(process.env).filter(([k])=>/^(SystemRoot|WINDIR|SYSTEMDRIVE|PATH|TEMP|TMP|COMSPEC|PATHEXT|ProgramFiles(?:\(x86\))?)$/i.test(k)));
const model="s0b-fixture";
const out=process.env.LCA_S0B_REPORT||path.join(repo,"validation-reports","s0b",Date.now()+"-"+crypto.randomBytes(4).toString("hex"),"summary.json");
function check(name,value){report.checks[name]=!!value;assert(value,name);}
function launch(file,args,opts){
  const child=spawn(file,args,{...opts,windowsHide:true,stdio:["pipe","pipe","pipe"]});
  const owner={child,closed:false,text:"",error:false};
  child.once("close",()=>owner.closed=true);
  child.on("error",()=>owner.error=true);child.stdin.on("error",()=>{});
  child.stdout.on("data",b=>owner.text=(owner.text+b).slice(-8192));child.stderr.on("data",b=>{if(process.env.S0B_DEBUG==="1")process.stderr.write(b);});
  return owner;
}
async function until(fn,label,ms=20000){
  const end=Date.now()+ms;
  for(;;){const val=await fn();if(val)return val;if(Date.now()>=end)throw Error("timeout: "+label);await pause(60);}
}
async function jsonFetch(url,secret,body,method="POST",wait=10000){
  const r=await fetch(url,{method,headers:{"authorization":secret,"content-type":"application/json"},
    body:body===undefined?undefined:JSON.stringify(body),redirect:"error",signal:AbortSignal.timeout(wait)});
  const text=await r.text();
  return {status:r.status,ok:r.ok,data:text?JSON.parse(text):null};
}
async function closeProc(owner,host){
  if(!owner)return false;
  if(!owner.closed){
    if(win||!host)owner.child.stdin.end();
    else if(owner.child.exitCode===null&&owner.child.signalCode===null)try{process.kill(-owner.child.pid,"SIGTERM");}catch{}
    try{await until(()=>owner.closed,"process close",45000);}catch{
      if(!win&&host&&owner.child.exitCode===null&&owner.child.signalCode===null)try{process.kill(-owner.child.pid,"SIGKILL");}catch{}
      else owner.child.kill();
      return false;
    }
  }
  if(host&&win){
    let receipt;try{receipt=JSON.parse(fs.readFileSync(host.file,"utf8"));}catch{}
    return owner.child.exitCode===0&&confirmedHostExit(receipt,host.token,owner.child.pid,process.pid);
  }
  return owner.closed;
}
async function runScenario(mode){
  phase=mode+"_startup";
  const dir=fs.mkdtempSync(path.join(folder,mode+"-"));
  const workspace=path.join(dir,"workspace");fs.mkdirSync(workspace);
  const home=path.join(dir,"home");fs.mkdirSync(home);
  const env={...safeEnv,HOME:home,USERPROFILE:home,APPDATA:path.join(home,"roaming"),LOCALAPPDATA:path.join(home,"local"),
      XDG_CONFIG_HOME:path.join(home,"config"),XDG_DATA_HOME:path.join(home,"data"),XDG_CACHE_HOME:path.join(home,"cache"),
      XDG_STATE_HOME:path.join(home,"state"),GIT_CONFIG_NOSYSTEM:"1",GIT_CONFIG_GLOBAL:path.join(home,"empty-gitconfig"),
      PYTHONUTF8:"1",PYTHONUNBUFFERED:"1"};
  fs.writeFileSync(env.GIT_CONFIG_GLOBAL,"");
  const toolToken=token(),adminToken=token(),providerToken=token(),password=token();
  let broker,native,host,provider,reader,eventsAbort;
  let scenario=mode!=="failed"?"success":"blocked",index=0,fixtures;
  const observed={toolAdvertised:false,nativeDescription:false,modelResult:false};const events=[];
  let status,api,admin;
  try{
    broker=launch(python,[path.join(__dirname,"broker.py"),"--workspace",workspace],
      {cwd:repo,env:{...env,S0B_TOOL_TOKEN:toolToken,S0B_ADMIN_TOKEN:adminToken}});
    const port=await until(()=>{if(broker.error||broker.closed)throw Error("broker startup");return broker.text.match(/"port":\s*(\d+)/)?.[1];},"broker");
    const origin="http://127.0.0.1:"+port;
    admin=async(route,body={})=>{const r=await jsonFetch(origin+route,"Bearer "+adminToken,body);assert(r.ok,"broker admin "+route+" "+r.status);return r.data;};
    fixtures=await admin("/fixtures");
    provider=http.createServer(async(req,res)=>{
      try{
        if(req.url!=="/v1/chat/completions"||req.headers.authorization!=="Bearer "+providerToken){res.writeHead(401).end();return;}
        const chunks=[];let size=0;for await(const chunk of req){size+=chunk.length;if(size>1024*1024){res.writeHead(413).end();return;}chunks.push(chunk);}
        const body=JSON.parse(Buffer.concat(chunks));
        const last=body.messages.findLastIndex(m=>m.role==="user");
        const tool=body.tools?.find(t=>t.function?.name==="shell")?.function;
        observed.toolAdvertised ||= !!tool;
        observed.nativeDescription ||= !!tool&&!tool.description?.includes("S0B controlled fixture");
        const delta=(d,reason=null)=>"data: "+JSON.stringify({id:"s0b",object:"chat.completion.chunk",model,choices:[{index:0,delta:d,finish_reason:reason}]})+"\n\n";
        res.writeHead(200,{"content-type":"text/event-stream"});
        if(body.messages.slice(last+1).some(m=>m.role==="tool"||m.tool_calls?.length)){
          const returned=JSON.stringify(body.messages.slice(last+1).filter(m=>m.role==="tool"));
          observed.modelResult ||= returned.includes("S0B_STDOUT")&&returned.includes("S0B_STDERR")&&returned.includes("exitCode")&&returned.includes("7");
          res.end(delta({role:"assistant",content:"fixture done"},"stop")+"data: [DONE]\n\n");return;
        }
        const input=fixtures[scenario]||fixtures.denied;
        // Intentionally request shell even when not advertised in failure mode.
        res.end(delta({role:"assistant",tool_calls:[{index:0,id:"call_s0b_"+index,type:"function",function:{name:"shell",arguments:JSON.stringify(input)}}]})+delta({},"tool_calls")+"data: [DONE]\n\n");
      }catch{res.destroy();}
    });
    await new Promise((resolve,reject)=>{provider.once("error",reject);provider.listen(0,"127.0.0.1",resolve);});
    // Configuration has only the loopback provider and exactly the local plugin.
    // The native shell action remains DENY; only the replacement's distinct
    // permission key is allowed in session creation. No Code Mode/subagents/MCP.
    const plugin=path.join(dir,"plugin");fs.mkdirSync(plugin);
    fs.copyFileSync(path.join(__dirname,"plugin.mjs"),path.join(plugin,"server.js"));
    fs.writeFileSync(path.join(plugin,"package.json"),JSON.stringify({name:"lca-s0b-fixture",type:"module"}));
    const config={policies:[{action:"provider.use",resource:"*",effect:"deny"},{action:"provider.use",resource:"s0b",effect:"allow"}],
      plugins:[...(mode==="disabled"?["-opencode.tool.shell"]:[]),{package:plugin,options:{origin,token:toolToken,failSetup:mode==="failed",nativeDisabled:mode==="disabled"}}],
      model:"s0b/"+model,providers:{s0b:{package:"@opencode/ai/providers/openai-compatible",
       settings:{baseURL:"http://127.0.0.1:"+provider.address().port+"/v1",apiKey:providerToken},
       models:{[model]:{name:model,capabilities:{tools:true},limit:{context:8192,output:512}}}}}};
    Object.assign(env,{OPENCODE_TEST_HOME:home,OPENCODE_CONFIG_DIR:path.join(home,"config"),
      OPENCODE_PASSWORD:password,OPENCODE_DISABLE_MODELS_FETCH:"1",OPENCODE_DISABLE_PROJECT_CONFIG:"1",
      OPENCODE_DISABLE_CLAUDE_CODE:"1",OPENCODE_CONFIG_CONTENT:JSON.stringify(config)});
    if(win){
      host={file:path.join(dir,"host-receipt.json"),token:crypto.randomBytes(16).toString("hex")};
      native=launch(python,["-m","agent.tools.opencode_host","--binary",binary,"--cwd",workspace,
        "--receipt",host.file,"--token",host.token,"--owner-pid",String(process.pid)],{cwd:repo,env});
    }else native=launch(binary,["serve","--hostname","127.0.0.1","--port","0"],{cwd:workspace,env,detached:true});
    const endpoint=await until(()=>{if(native.closed||native.error)throw Error("native startup");return native.text.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];},"native server",35000);
    const basic="Basic "+Buffer.from("opencode:"+password).toString("base64");
    api=async(route,method="GET",body)=>{const r=await jsonFetch(endpoint+route,basic,body,method,30000);assert(r.ok,route.split("?")[0]+" HTTP "+r.status);return r.data;};
    const info=await api("/api/info");check(mode+"_version",[lock.version,lock.version.slice(1),"opencode "+lock.version].includes(info.version));
    const noauth=await fetch(endpoint+"/api/info",{signal:AbortSignal.timeout(5000)});check(mode+"_requires_auth",noauth.status===401);await noauth.body?.cancel();
    const location="?"+new URLSearchParams({"location[directory]":workspace});
    eventsAbort=new AbortController();
    const stream=await fetch(endpoint+"/api/event",{headers:{authorization:basic},signal:eventsAbort.signal});assert(stream.ok);
    reader=stream.body.getReader();
    const consume=(async()=>{let buf="";const decoder=new TextDecoder();for(;;){const {done,value}=await reader.read();if(done)break;
      buf+=decoder.decode(value,{stream:true}).replace(/\r/g,"");for(;;){const i=buf.indexOf("\n\n");if(i<0)break;
      const raw=buf.slice(0,i);buf=buf.slice(i+2);const line=raw.split("\n").filter(l=>l.startsWith("data:")).map(l=>l.slice(5).trim()).join("\n");
      if(line&&events.length<20000)events.push(JSON.parse(line));}}})();
    void consume.catch(()=>{});
    phase=mode+"_session";
    const session=(await api("/api/session","POST",{title:"S0B isolated",location:{directory:workspace},permissions:[
      {action:"*",resource:"*",effect:"deny"},{action:"lca_broker_shell",resource:"*",effect:"allow"}]})).data.id;
    await api("/api/session/"+session+"/model","POST",{model:{id:model,providerID:"s0b"}});
    const route="/api/session/"+session;
    const pluginState=async()=>{const inv=await api("/api/plugin"+location);return inv.data?.find(p=>p.id==="lca-s0b-fixture");};
    phase=mode+"_plugin";
    if(mode!=="failed"){
      await until(async()=> {const p=await pluginState();if(p?.state?.status==="failed"){if(process.env.S0B_DEBUG==="1")console.error(p.state.error);throw Error("plugin activation failed");} return (await admin("/status")).ready;},"broker readiness",25000);
      const pluginInfo=await until(async()=>{const p=await pluginState();return p?.state?.status==="active"?p:null;},"plugin active");
      check(mode+"_plugin_active",!!pluginInfo);
      await admin("/admit",{sessionID:session});
      const prompt=async(which,interrupt=false)=>{
        phase=mode+"_"+which;scenario=which;index++;
        const start=events.length;
        const call=api(route+"/prompt","POST",{text:"S0B isolated fixture "+index,id:"msg_s0b_"+crypto.randomBytes(12).toString("hex")});
        // Don't allow unhandled rejection while waiting for streaming event.
        void call.catch(()=>{});
        if(interrupt){
          await until(async()=> (await admin("/status")).records.some(r=>r.case==="cancel"&&r.stream&&r.state==="running"),"stream before cancel");
          await api(route+"/interrupt","POST");
        }
        await call;
        await until(()=>events.slice(start).some(e=>e.data?.sessionID===session&&/^session\.execution\.(succeeded|failed|interrupted)$/.test(e.type)), "execution "+which,30000);
        return events.slice(start);
      };
      const successEvents=await prompt("success");
      status=await admin("/status");
      let success=status.records.find(r=>r.case==="success");
      const operation=successEvents.find(e=>e.type==="session.tool.called"&&e.data?.sessionID===session)?.data;
      const fingerprint=operation&&crypto.createHash("sha256").update(JSON.stringify([operation.sessionID,operation.assistantMessageID,operation.id])).digest("hex");
      check(mode+"_operation_identity_exact",typeof fingerprint==="string"&&success?.operation_fingerprint===fingerprint);
      if(mode==="disabled"){
        check("native_plugin_disable_directive",observed.toolAdvertised&&!observed.nativeDescription&&!!success&&success.same_invocation&&success.cleanup&&success.exit_code===7);
        check("disabled_mode_marker",fs.existsSync(path.join(workspace,"approved-marker.txt")));
        if(win)check("disabled_broker_windows_job",success.windows_creation_bound&&success.job_active_processes===0&&success.cleanup);
        report.disabledMode={nativeDescriptionRewritten:observed.nativeDescription,brokerInvocation:true};
        const raw=await api("/api/shell"+location,"POST",{command:"echo direct > native-direct-marker.txt",cwd:workspace,timeout:5000});
        check("native_disable_does_not_disable_shell_api",!!raw.data&&await until(()=>fs.existsSync(path.join(workspace,"native-direct-marker.txt")),"direct marker",5000));
        await api(route+"/shell","POST",{command:"echo direct > native-session-marker.txt"});
        check("native_disable_does_not_disable_session_shell",await until(()=>fs.existsSync(path.join(workspace,"native-session-marker.txt")),"session shell marker",5000));
        return;
      }
      check("replacement_model_invocation",observed.toolAdvertised&&!!success);
      report.model_description_rewritten=observed.nativeDescription;
      check("final_parameters",success?.identity&&success.command_exact&&success.cwd_exact&&success.timeout_exact&&success.same_invocation);
      check("stdout_stderr_exit_code",success?.stdout_seen&&success.stderr_seen&&success.exit_code===7&&success.cleanup);
      check("model_receives_result",observed.modelResult);
      check("approved_marker",fs.existsSync(path.join(workspace,"approved-marker.txt")));
      check("native_tool_no_permission_prompt",!successEvents.some(e=>e.type==="permission.asked"));
      check("progress_event",successEvents.some(e=>e.type==="session.tool.progress"&&JSON.stringify(e.data).includes("S0B_STD")));
      // Replayed identity/invalid session probes are direct broker requests with fixed fixtures.
      const wrong={...fixtures.success,cwd:workspace,sessionID:"ses_wrong",messageID:"msg_fixture",callID:"call_fixture",agent:"build"};
      delete wrong.workdir;
      check("wrong_identity_rejected",(await jsonFetch(origin+"/execute","Bearer "+toolToken,wrong)).status===403);
      check("wrong_token_rejected",(await jsonFetch(origin+"/execute","Bearer "+token(),wrong)).status===401);
      const countBeforeReplay=(await admin("/status")).records.length;
      const replay={...wrong,sessionID:session,messageID:operation.assistantMessageID,callID:operation.id};
      check("replay_rejected",(await jsonFetch(origin+"/execute","Bearer "+toolToken,replay)).status===403&&
        (await admin("/status")).records.length===countBeforeReplay);
      await prompt("denied");
      check("policy_denial_no_marker",!fs.existsSync(path.join(workspace,"denied-marker.txt"))&&(await admin("/status")).records.some(r=>r.state==="denied"&&!r.spawned));
      await prompt("timeout");
      const timed=await until(async()=> (await admin("/status")).records.find(r=>r.case==="timeout"&&r.state==="timeout"),"timeout receipt");
      check("timeout_cleanup",timed.cleanup&&!fs.existsSync(path.join(workspace,"late-marker.txt")));
      await prompt("cancel",true);
      const cancelled=await until(async()=> (await admin("/status")).records.find(r=>r.case==="cancel"&&r.state==="cancelled"),"cancel receipt");
      check("cancel_cleanup",cancelled.cleanup&&cancelled.stream&&!fs.existsSync(path.join(workspace,"late-marker.txt")));
      await admin("/disable");
      const count=(await admin("/status")).records.length;
      const disabledEvents=await prompt("denied");
      check("broker_unavailable",(await admin("/status")).records.length===count&&disabledEvents.some(e=>e.type==="session.tool.failure"||e.type==="session.tool.error"||e.type==="session.tool.failed")&&!fs.existsSync(path.join(workspace,"denied-marker.txt")));
      await admin("/enable");
      // A deliberate authenticated native shell HTTP request bypasses tool
      // registry. Only harmless fixture marker in ephemeral workspace.
      const direct=await api("/api/shell"+location,"POST",{command:"echo direct > native-direct-marker.txt",cwd:workspace,timeout:5000});
      check("raw_native_endpoint_bypass_observed",!!direct.data&&await until(()=>fs.existsSync(path.join(workspace,"native-direct-marker.txt")),"direct marker",5000));
      report.bypassObserved=true;
      status=await admin("/status");
      report.records=status.records.map(({operation_fingerprint,...safe})=>safe);
      // Actual transport loss while the plugin remains active; no fallback.
      check("broker_shutdown_before_socket_test",await closeProc(broker,false));
      fs.unlinkSync(path.join(workspace,"approved-marker.txt"));
      const disconnected=await prompt("success");
      check("broker_socket_unavailable",disconnected.some(e=>e.type==="session.tool.failed")&&!fs.existsSync(path.join(workspace,"approved-marker.txt")));
      if(win)check("broker_windows_jobs",status.records.filter(r=>r.spawned).every(r=>r.windows_creation_bound&&r.job_active_processes===0&&r.cleanup));
    }else{
      const state=await until(async()=>{const p=await pluginState();return p?.state?.status==="failed"?p:null;},"failed plugin state",25000);
      check("plugin_failed_state",!!state&&!(await admin("/status")).ready);
      index++;
      await api(route+"/prompt","POST",{text:"Attempt unavailable native shell",id:"msg_s0b_"+crypto.randomBytes(12).toString("hex")});
      await until(()=>events.some(e=>e.data?.sessionID===session&&/^session\.execution\.(succeeded|failed|interrupted)$/.test(e.type)),"failed plugin execution");
      check("native_denied_on_plugin_failure",!observed.toolAdvertised&&!observed.nativeDescription&&!(await admin("/status")).records.length&&!fs.existsSync(path.join(workspace,"denied-marker.txt")));
    }
  }finally{
    eventsAbort?.abort();await reader?.cancel().catch(()=>{});
    const nativeClean=await closeProc(native,win?host:true);
    if(provider){provider.closeAllConnections();provider.close();}
    const brokerClean=await closeProc(broker,false);
    report.checks[mode+"_native_cleanup"]=nativeClean;
    report.checks[mode+"_broker_closed"]=brokerClean;
  }
}
(async()=>{
  try{
    assert(win||process.platform==="linux","Windows/Linux x64 only");
    assert(process.arch==="x64");
    const emptyGit=path.join(folder,"empty-gitconfig");fs.writeFileSync(emptyGit,"");
    const gitEnv={...safeEnv,HOME:folder,USERPROFILE:folder,GIT_CONFIG_NOSYSTEM:"1",GIT_CONFIG_GLOBAL:emptyGit};
    const git=(...args)=>execFileSync("git",["--no-optional-locks","-c","core.fsmonitor=false",...args],{cwd:repo,env:gitEnv,encoding:"utf8",timeout:10000,windowsHide:true}).trim();
    report.commit=git("rev-parse","HEAD");
    check("branch",git("branch","--show-current")==="fix/p0-run-lifecycle");
    check("tracked_checkout_clean",git("status","--porcelain","--untracked-files=no")==="");
    check("binary_hash",sha(binary)===(win?lock.executable_sha256:linuxHash));
    await runScenario("active");await runScenario("disabled");await runScenario("failed");
    report.result=Object.values(report.checks).every(Boolean)?"POC_PASS_WITH_BYPASS":"BLOCKED";
  }catch(error){
    if(process.env.S0B_DEBUG==="1")console.error(error);
    report.error={phase,kind:error.name||"Error",failedCheck:Object.entries(report.checks).find(([,v])=>!v)?.[0]??null};
  }
  // No raw events, path, identity, tokens, command, stdout/stderr, or company info.
  fs.mkdirSync(path.dirname(out),{recursive:true});fs.writeFileSync(out,JSON.stringify(report,null,2),{flag:"wx"});
  console.log("S0B_REDACTED_SUMMARY "+JSON.stringify(report));
  console.log("Summary:",path.relative(repo,out));
  process.exitCode=report.result==="POC_PASS_WITH_BYPASS"?0:1;
})();
