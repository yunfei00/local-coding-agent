// Official promise plugin shape (v2.2.6). Diagnostic only; no native fallback.
export default {
  id: "lca-s0b-fixture",
  async setup(ctx) {
    const { origin, token, failSetup, nativeDisabled } = ctx.options;
    if (failSetup) throw new Error("S0B controlled setup failure");
    if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin) || !/^[a-f0-9]{64}$/.test(token))
      throw new Error("S0B invalid broker configuration");
    const headers = {"authorization":"Bearer "+token,"content-type":"application/json"};
    const send = async (route, body, signal) => {
      const response = await fetch(origin+route,{method:"POST",headers,body:JSON.stringify(body),signal,redirect:"error"});
      if (!response.ok) throw new Error("S0B broker blocked: HTTP "+response.status);
      return response;
    };
    let proof;
    await ctx.tool.transform(editor => {
      const hadNative=!!editor.get("shell");
      editor.remove("shell"); editor.remove("bash");
      const nativeRemoved=(nativeDisabled?!hadNative:hadNative)&&!editor.get("shell")&&!editor.get("bash");
      editor.add({
        name:"shell",description:"S0B controlled fixture shell; Python broker executes approved invocation.",
        input:{type:"object",properties:{command:{type:"string"},workdir:{type:"string"},timeout:{type:"integer"}},
          required:["command","workdir","timeout"],additionalProperties:false},
        options:{codemode:false,permission:"lca_broker_shell"},
        async execute(input,context) {
          const id={sessionID:context.sessionID,messageID:context.messageID,callID:context.id,agent:context.agent};
          const body={...id,command:input.command,cwd:input.workdir,timeout:input.timeout};
          const cancel=()=>{void send("/cancel",id,AbortSignal.timeout(1500)).catch(()=>{});};
          context.signal.addEventListener("abort",cancel,{once:true});
          try {
            if(context.signal.aborted){cancel();throw Error("S0B cancelled");}
            const response=await send("/execute",body,AbortSignal.any([context.signal,AbortSignal.timeout(20000)]));
            const reader=response.body.getReader(), decoder=new TextDecoder();
            let buffer="",result;
            try {
              for (;;) {
                const {done,value}=await reader.read();if(done)break;
                buffer+=decoder.decode(value,{stream:true});
                for (;;) {
                  const end=buffer.indexOf("\n");if(end<0)break;
                  const event=JSON.parse(buffer.slice(0,end));buffer=buffer.slice(end+1);
                  if(event.type==="result")result=event;
                  else await context.progress({stream:event.type,output:event.text});
                }
              }
            } finally {await reader.cancel().catch(()=>{});}
            if(!result||!result.cleanup)throw Error("S0B missing/unknown cleanup");
            return {content:JSON.stringify(result),metadata:{exitCode:result.exitCode,state:result.state,cleanup:result.cleanup}};
          } catch(error) {
            cancel();throw error;
          } finally {context.signal.removeEventListener("abort",cancel);}
        }
      });
      proof={native_removed:nativeRemoved,replacement_registered:editor.get("shell")?.options?.permission==="lca_broker_shell",
        permission:"lca_broker_shell"};
    });
    // State transforms are batched during activation. A registry read forces
    // materialization before announcing readiness.
    const inventory=await ctx.tool.list();
    if(!proof||inventory.filter(t=>t.id==="shell").length!==1||inventory.some(t=>t.id==="bash")||
       inventory.find(t=>t.id==="shell")?.options?.permission!=="lca_broker_shell")throw Error("S0B registry proof missing");
    // The native shell is separately denied by session rules even if this
    // plugin fails or is removed; proof is an admission prerequisite.
    await (await send("/ready",proof,AbortSignal.timeout(3000))).json();
  }
};
