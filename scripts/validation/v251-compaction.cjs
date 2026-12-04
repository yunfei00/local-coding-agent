/* Native OpenCode format, session store, compaction and resume. Only model replies are simulated. */
const assert=require("node:assert/strict");
const fs=require("node:fs/promises");
const path=require("node:path");
const {setTimeout:wait}=require("node:timers/promises");
const {OpenCodeSupervisor}=require("../../desktop/dist-electron/openCodeSupervisor.js");
const {OpenCodeAdapter}=require("../../desktop/dist-electron/engineAdapter.js");
const {OpenCodeChat}=require("../../desktop/dist-electron/openCodeChat.js");
const {startOpenCodeModel}=require("../../desktop/dist-electron/openCodeConfig.js");
const {readEngineEvents}=require("../../desktop/dist-electron/openCodeEvents.js");
const lock=require("./opencode/version-lock.json");

async function main(){
  const reports=path.resolve("validation-reports");
  await fs.mkdir(reports,{recursive:true});
  const folder=await fs.mkdtemp(path.join(reports,"v251-compaction-"));
  const binary=path.resolve(process.env.LCA_OPENCODE_BINARY||"build/opencode-runtime/opencode.exe");
  const model="native-compaction-fixture";
  const supervisor=new OpenCodeSupervisor();
  const controller=new AbortController();
  const goal="VERIFIED_TASK_GOAL";
  const summary="## Objective\n- "+goal+"\n\n## Work State\n### Completed\n- CHECKPOINT_SUMMARY 已确认一个不应重复的操作\n"+
    "\n## Next Move\n1. Continue from the verified step.";
  const wire=[];
  const overflow=process.argv.includes("--overflow");
  let overflowSent=false;
  let phase="history";
  let gateway;
  let reader;
  try{
    gateway=await startOpenCodeModel({
      connections:[{connection_id:"fixture",display_name:"Fixture",provider_type:"ollama",
        base_url:"http://127.0.0.1:1",credential_reference:null,enabled:true}],
      profiles:[{model_profile_id:"fixture",connection_id:"fixture",model_id:model,display_name:model,
        context_window:32768,max_output_tokens:512,tool_mode:"none"}],
    },{},{}, "fixture", undefined, undefined, [], undefined, undefined, async(_url,request)=>{
      const {messages}=JSON.parse(request.body);
      const text=JSON.stringify(messages);
      wire.push({phase,hasGoal:text.includes(goal),hasSummary:text.includes("CHECKPOINT_SUMMARY")});
      if(phase==="overflow"&&!overflowSent){
        overflowSent=true;
        return new Response(JSON.stringify({error:{code:"context_length_exceeded",message:"Fixture maximum context length reached"}}),
          {status:400,headers:{"content-type":"application/json"}});
      }
      const compacting=phase==="compaction"||phase==="overflow"&&text.includes("## Objective")&&!text.includes("CHECKPOINT_SUMMARY");
      if(compacting)wire.at(-1).phase="compaction";
      else if(phase==="overflow"&&text.includes("CHECKPOINT_SUMMARY"))wire.at(-1).phase="resume";
      const reply=compacting?summary:phase==="resume"||phase==="overflow"?"Verified continuation":"History accepted";
      const frame=(delta,finish_reason)=>"data: "+JSON.stringify({id:"native-test",object:"chat.completion.chunk",created:1,
        model,choices:[{index:0,delta,finish_reason}]})+"\n\n";
      return new Response(frame({role:"assistant",content:reply},null)+frame({},"stop")+"data: [DONE]\n\n",
        {headers:{"content-type":"text/event-stream"}});
    });
    await supervisor.start(binary,folder,{configContent:gateway.configContent,cwd:folder,allowPrompt:true,compatibilityProbe:true,
      binarySha256:lock.executable_sha256,expectedVersion:[lock.version,lock.version.slice(1),"opencode "+lock.version.slice(1)]});
    const adapter=new OpenCodeAdapter((...args)=>supervisor.request(...args));
    const id=await adapter.create(folder,"Compaction validation");
    const route="/api/session/"+id;
    await supervisor.request(route+"/model","POST",{model:gateway.model});
    const chat=new OpenCodeChat(supervisor);
    const send=async(prompt,expected)=>{
      let text="";
      const result=await chat.run(id,prompt,delta=>{text+=delta;},AbortSignal.timeout(30_000));
      assert.equal(result.outcome,"succeeded");
      assert.equal(text,expected);
    };
    await send("Task goal: "+goal,"History accepted");
    await send("The first step is complete. Keep its result.","History accepted");
    phase=overflow?"overflow":"compaction";
    const events=await supervisor.events(controller.signal);
    const observed=[];
    reader=(async()=>{
      for await(const event of readEngineEvents(events)){
        if(event.data.data?.sessionID===id&&event.data.type?.startsWith("session.compaction.")){
          observed.push(event.data.type);
          if(event.data.type.endsWith(".failed")) console.error(JSON.stringify(event.data.data.error??{}));
          if(event.data.type.endsWith(".ended")||event.data.type.endsWith(".failed"))return;
        }
      }
    })();
    if(overflow)await send("Recover automatically after context overflow.","Verified continuation");
    else await supervisor.request(route+"/compact","POST");
    await Promise.race([reader,wait(25_000,undefined,{signal:controller.signal}).then(()=>{throw new Error("No native compaction end event");})]);
    assert(observed.includes("session.compaction.ended"),JSON.stringify(observed));
    const context=await supervisor.request(route+"/context");
    assert(JSON.stringify(context).includes("CHECKPOINT_SUMMARY"),"Native session context must contain the stored summary");
    if(!overflow){
      phase="resume";
      await send("Continue from the verified context","Verified continuation");
    }
    assert(wire.some(item=>item.phase==="compaction"&&item.hasGoal));
    assert(wire.some(item=>item.phase==="resume"&&item.hasSummary));
    const report={status:"PASS",version:lock.version,overflow,realModelRequests:0,modelRequests:wire.length,observed,wire};
    await fs.writeFile(path.join(folder,"report.json"),JSON.stringify(report,null,2));
    console.log(JSON.stringify({...report,folder}));
  }finally{
    controller.abort();
    await reader?.catch(()=>{});
    await gateway?.close();
    await supervisor.stop();
  }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
