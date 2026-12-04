export type ModelPolicy={
  mode:"fixed"|"priority"|"available"|"all";
  profiles:string[];
  requests:number;
  tokens:number;
  seconds:number;
  allowOnline:boolean;
  allowCharges:boolean;
};
export type ModelCandidate={id:string;online:boolean;enabled:boolean;vision?:boolean;tools?:boolean};
type Failure="connection"|"rate_limit"|"quota"|"timeout"|"not_found"|"authentication"|"unavailable"|"no_response"|"denied"|"budget"|"uncertain"|"output_limit";
type Outcome={text:string}|{failure:Failure};
type Attempt={id:string;status:"succeeded"|"failed"|"skipped";reason?:Failure};
type Run=(candidate:ModelCandidate,reserve:(inputBytes:number,maxOutput:number)=>Promise<void>,signal:AbortSignal)=>Promise<Outcome>;

export function parseModelPolicy(input:unknown):ModelPolicy{
  const value=input as Partial<ModelPolicy>|null;
  if(!value||!["fixed","priority","available","all"].includes(String(value.mode))||
     !Array.isArray(value.profiles)||value.profiles.length<1||
     new Set(value.profiles).size!==value.profiles.length||
     value.profiles.some(id=>typeof id!=="string"||!(/^[A-Za-z0-9_-]{1,100}$/).test(id))||
     value.mode==="fixed"&&value.profiles.length!==1||
     !Number.isInteger(value.requests)||value.requests!<1||value.requests!>32||
     !Number.isInteger(value.tokens)||value.tokens!<128||value.tokens!>2_000_000||
     !Number.isInteger(value.seconds)||value.seconds!<5||value.seconds!>600||
     typeof value.allowOnline!=="boolean"||typeof value.allowCharges!=="boolean")
    throw new Error("模型策略、授权范围或预算无效");
  return {mode:value.mode!,profiles:[...value.profiles],requests:value.requests!,tokens:value.tokens!,
    seconds:value.seconds!,allowOnline:value.allowOnline,allowCharges:value.allowCharges};
}

/** Dispatch only independent analysis. The caller owns and checkpoints external effects. */
export async function analyzeWithModels(policy:ModelPolicy,models:readonly ModelCandidate[],run:Run,signal:AbortSignal,
  required:{vision?:boolean;tools?:boolean;unlimitedLocal?:boolean;unlimitedOnline?:ReadonlySet<string>}={},record?: (attempt:Attempt)=>Promise<void>){
  const ordered=policy.profiles.map(id=>models.find(model=>model.id===id)??{id,enabled:false,online:false});
  if(policy.mode==="available")ordered.sort((left,right)=>Number(left.online)-Number(right.online));
  const attempts:Attempt[]=[],results:{id:string;text:string}[]=[];
  const add=async(item:Attempt)=>{attempts.push(item);await record?.(item);};
  let requests=0,tokens=0;
  let meteredRequests=0,meteredTokens=0;
  let exhausted=false;
  for(const candidate of ordered){
    signal.throwIfAborted();
    if(exhausted)break;
    if(!candidate.enabled||required.vision&&!candidate.vision||required.tools&&!candidate.tools){
      await add({id:candidate.id,status:"skipped",reason:"unavailable"});continue;
    }
    if(candidate.online&&(!policy.allowOnline||!policy.allowCharges)){
      await add({id:candidate.id,status:"skipped",reason:"denied"});continue;
    }
    const metered=candidate.online?!required.unlimitedOnline?.has(candidate.id):!required.unlimitedLocal;
    const deadline=metered?AbortSignal.timeout(policy.seconds*1000):undefined;
    const runSignal=deadline?AbortSignal.any([signal,deadline]):signal;
    const reservation=async(inputBytes:number,maxOutput:number)=>{
      runSignal.throwIfAborted();
      if(!Number.isSafeInteger(inputBytes)||inputBytes<0||!Number.isSafeInteger(maxOutput)||maxOutput<1)
        throw new Error("模型网关预算参数无效");
      if(metered&&(meteredRequests>=policy.requests||meteredTokens+inputBytes+maxOutput>policy.tokens)){
        exhausted=true;throw new Error("工作流模型预算已用尽");
      }
      // Reserve a conservative count before dispatch, including unsuccessful calls.
      requests++;tokens+=inputBytes+maxOutput;
      if(metered){meteredRequests++;meteredTokens+=inputBytes+maxOutput;}
    };
    let response:Outcome;
    try{response=await run(candidate,reservation,runSignal);}
    catch{
      signal.throwIfAborted();
      response={failure:exhausted?"budget":deadline?.aborted?"timeout":"uncertain"};
    }
    signal.throwIfAborted();
    if("text" in response&&response.text.trim()&&!deadline?.aborted){
      results.push({id:candidate.id,text:response.text.trim()});
      await add({id:candidate.id,status:"succeeded"});
      if(policy.mode!=="all")break;
      continue;
    }
    const failure="failure" in response?response.failure:deadline?.aborted?"timeout":"no_response";
    await add({id:candidate.id,status:"failed",reason:failure});
    if(failure==="denied"||failure==="budget"||failure==="uncertain"||policy.mode==="fixed")break;
  }
  return {results,attempts,requests,reservedTokens:tokens};
}
