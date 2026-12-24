import {mkdtemp,rm} from "node:fs/promises";
import path from "node:path";
import {acquireEngineLease} from "./engineLease";
import {finishOwnedExecution} from "./ownedEngineLifecycle";
import {OpenCodeSupervisor} from "./openCodeSupervisor";
import {OpenCodeAdapter} from "./engineAdapter";
import {OpenCodeChat} from "./openCodeChat";
import {startOpenCodeModel} from "./openCodeConfig";

export async function readOnlyOpenCodeAnalysis(input:{
  catalog:Parameters<typeof startOpenCodeModel>[0];config:Parameters<typeof startOpenCodeModel>[1];
  credentials:Parameters<typeof startOpenCodeModel>[2];profileId:string;
  globalUsage:Parameters<typeof startOpenCodeModel>[4];reserveOnline?:Parameters<typeof startOpenCodeModel>[5];
  request:typeof fetch;reserve:(inputBytes:number,maxOutput:number)=>Promise<void>;
  execution?:Parameters<typeof startOpenCodeModel>[11];
  onUsage?:(usage:ReturnType<Awaited<ReturnType<typeof startOpenCodeModel>>["usage"]>)=>void;
  engine:{binary:string;version:string;sha256:string};temp:string;dataDir:string;prompt:string;signal:AbortSignal;
}){
  if(!input.prompt||Buffer.byteLength(input.prompt)>65536)throw new Error("分析输入超过限制");
  input.signal.throwIfAborted();
  const release=await acquireEngineLease(input.dataDir);
  const supervisor=new OpenCodeSupervisor();
  let gateway:Awaited<ReturnType<typeof startOpenCodeModel>>|undefined;
  let folder:string|undefined;
  try{
    folder=await mkdtemp(path.join(input.temp,"lca-analysis-"));
    const catalog={...input.catalog,profiles:input.catalog.profiles.map(profile=>profile.model_profile_id===input.profileId?
      {...profile,tool_mode:"none"}:profile)};
    gateway=await startOpenCodeModel(catalog,input.config,input.credentials,input.profileId,input.globalUsage,
      input.reserveOnline,[],undefined,undefined,input.request,{reserve:input.reserve},input.execution);
    const {binary,version,sha256}=input.engine;
    await supervisor.start(binary,folder,{configContent:gateway.configContent,allowPrompt:true,cwd:folder,
      binarySha256:sha256,expectedVersion:[version,version.replace(/^v/,""),"opencode "+version]});
    const adapter=new OpenCodeAdapter((route,method,body)=>supervisor.request(route,method,body));
    const id=await adapter.create(folder,"Authorized read-only analysis");
    await supervisor.request("/api/session/"+encodeURIComponent(id)+"/model","POST",{model:gateway.model});
    let text="";
    const outputLimit=new AbortController();
    const result=await new OpenCodeChat(supervisor).run(id,input.prompt,delta=>{
      if(text.length+delta.length>2*1024*1024){outputLimit.abort();return;}
      text+=delta;
    },AbortSignal.any([input.signal,outputLimit.signal])).catch(error=>{if(outputLimit.signal.aborted)return undefined;throw error;});
    const trace=gateway.usage();
    if(outputLimit.signal.aborted||trace.incompleteOutput)return {failure:"output_limit" as const};
    if(result?.outcome==="succeeded"&&text.trim())return {text};
    if(trace.interruption?.category==="quota")return {failure:"quota" as const};
    if(trace.interruption?.source==="gateway")return {failure:trace.interruption.category==="time"?"timeout" as const:
      trace.interruption.category==="loop"?"uncertain" as const:"budget" as const};
    const status=trace.lastStatus;
    if(status===429)return {failure:"rate_limit" as const};
    if(status===401||status===403)return {failure:"authentication" as const};
    if(status===404)return {failure:"not_found" as const};
    if(status===502||status===503||status===504)return {failure:"connection" as const};
    if(status&&status>=400)return {failure:"unavailable" as const};
    return {failure:"no_response" as const};
  }finally{
    try{if(gateway)input.onUsage?.(gateway.usage());}
    finally{
      await finishOwnedExecution([["model gateway",async()=>{await gateway?.close();}],
        ["OpenCode process tree",()=>supervisor.stop()]],undefined,release);
      if(folder&&/^lca-analysis-[a-z0-9]+$/i.test(path.relative(input.temp,folder)))
        await rm(folder,{recursive:true,force:true}).catch(()=>{});
    }
  }
}
