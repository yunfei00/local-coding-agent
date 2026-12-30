import {createServer} from "node:http";
import {createHash,randomBytes,timingSafeEqual} from "node:crypto";
import {Readable,Transform} from "node:stream";
import {StringDecoder} from "node:string_decoder";
import {pipeline} from "node:stream/promises";
import {setTimeout as delay} from "node:timers/promises";
import {classifyProviderLimit,retryAfterMs,type ModelInterruption} from "./gatewayRateLimit";
import {imageDataUri,MAX_CONTEXT_IMAGE_BYTES} from "./visionInput";

export type GatewayVision = {
  minImages:number;
  authorize?:()=>Promise<boolean>;
  recovery?:{
    prompt:()=>string;
    current:boolean;
    originalPrompt?:string;
    required:ReadonlyArray<{sha256:string;mime:string;load:()=>Promise<string>}>;
  };
};

type RelayMessage={role?:string;content?:unknown};
function textMatches(message:RelayMessage, prompt:string){
  if(!prompt || message?.role!=="user")return false;
  const content=message.content;
  const parts=Array.isArray(content)?content.filter(p=>p?.type==="text").map(p=>p.text):[content];
  return parts.some(value=>typeof value==="string" &&
    ("\n"+value.trim().replace(/\r\n/g,"\n")+"\n").includes("\n"+prompt.replace(/\r\n/g,"\n")+"\n"));
}
function digest(data:string){
  return createHash("sha256").update(Buffer.from(data,"base64")).digest("hex");
}

export type ContextSample={input:number;output:number;source:"provider"|"estimated"};
export type GatewayLimits={onContext?:(sample:ContextSample)=>void;requests:number|null;inputBytes:number;maxOutput:number;durationMs:number|null;allowTools?:boolean;upstreamBaseUrl?:string;requestMs?:number;firstActivityMs?:number;idleActivityMs?:number;reserveTokens?:number;temperature?:number;reasoningEffort?:"none"|"high";retryConnection?:boolean;vision?:GatewayVision;reserve?: (inputBytes:number, maxOutput:number)=>Promise<void>;request?:typeof fetch};
export type CompatibleEndpoint = { baseUrl:string; apiKey?:string };
export class ModelReservationDenied extends Error {}
const MAX_JSON_RESPONSE_BYTES = 2 * 1024 * 1024;
const MAX_SSE_LINE_BYTES = 1024 * 1024;
const MAX_SSE_RESPONSE_BYTES = 32 * 1024 * 1024;
// Include SSE framing and JSON overhead for providers that emit tiny deltas.
const SSE_BYTES_PER_OUTPUT_TOKEN = 512;
const forwardedFields = ["top_p","stop","seed","presence_penalty","frequency_penalty","response_format",
  "parallel_tool_calls","reasoning_effort","thinking","reasoning","stream_options"] as const;
const parameterNames = new Set(["model","temperature","top_p","n","presence_penalty","frequency_penalty","max_tokens",
  "max_completion_tokens","reasoning_effort","thinking","reasoning_content","tool_choice","tools","messages","stream_options"]);

function providerError(payload: unknown, status: number) {
  const value = payload && typeof payload === "object" && "error" in payload ? payload.error : undefined;
  const error = value && typeof value === "object" ? value as Record<string, unknown> : {};
  const message = String(error.message ?? (typeof value === "string" ? value : "")).slice(0,8192);
  const param = [error.param, ...parameterNames].find(value => typeof value === "string" && parameterNames.has(value) &&
    (value === error.param || new RegExp(`\\b${value}\\b`, "i").test(message)));
  const code = [error.code,error.type].find(value => typeof value === "string" &&
    /^(invalid_request_error|invalid_request|invalid_parameter|invalid_value|unsupported_parameter|unsupported_value|model_not_found|context_length_exceeded|insufficient_quota|authentication_error|invalid_api_key|rate_limit_exceeded)$/i.test(value));
  const describe = /context.length|maximum.context|context window|too many tokens/i.test(message) ? "上下文超出供应商限制" :
    /reasoning_content/i.test(message) && /required|missing|must/i.test(message) ? "供应商需要保留历史 reasoning_content" :
    /not supported|unsupported|unrecognized|unknown parameter/i.test(message) ? "供应商不支持该参数或格式" :
    /fixed|only .* supported|must (?:be|equal) /i.test(message) ? "供应商要求固定参数值或指定格式" :
    status === 401 || status === 403 ? "供应商拒绝凭据或模型权限" :
    status === 404 || code === "model_not_found" ? "供应商未找到模型或端点" : "供应商拒绝请求";
  return {message:[describe, code && `code=${code}`, param && `param=${param}`].filter(Boolean).join(" / "),
    ...(code?{code}:{}),...(param?{param}:{})};
}

async function readError(response: Response): Promise<unknown> {
  if (!response.body) return;
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const {done,value} = await reader.read();
      if (done) return JSON.parse(Buffer.concat(chunks).toString("utf8"));
      size += value.byteLength;
      if (size > 16 * 1024) return;
      chunks.push(value);
    }
  } catch {
    return undefined;
  } finally {
    void reader.cancel().catch(()=>{});
  }
}
export async function startLocalModelGateway(model:string,upstreamPort:number,limits:GatewayLimits){
  if(!/^[a-zA-Z0-9][a-zA-Z0-9_.:/-]{0,127}$/.test(model))throw new Error("Invalid model");
  if(!Number.isInteger(upstreamPort)||upstreamPort<1||upstreamPort>65535)throw new Error("Invalid upstream port");
  const upstreamUrl=new URL(limits.upstreamBaseUrl??('http://127.0.0.1:'+upstreamPort));
  if(upstreamUrl.protocol!=="http:"||upstreamUrl.username||upstreamUrl.password||upstreamUrl.search||upstreamUrl.hash||upstreamUrl.pathname!=="/"||! /^(localhost|127\.\d+\.\d+\.\d+|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+)$/.test(upstreamUrl.hostname))throw new Error("Invalid private Ollama address");
  return startCompatibleGateway(model,{baseUrl:upstreamUrl.origin+"/v1"},limits);
}

export async function startCompatibleGateway(model:string,endpoint:CompatibleEndpoint,limits:GatewayLimits){
  if(limits.inputBytes>32*1024*1024)throw new Error("Gateway request exceeds hard transport ceiling");
  if (!model || model.length > 256 || /[\r\n\0]/.test(model)) throw new Error("Invalid model");
  const upstreamUrl = new URL(endpoint.baseUrl);
  if (!["http:", "https:"].includes(upstreamUrl.protocol) || upstreamUrl.username || upstreamUrl.password || upstreamUrl.search || upstreamUrl.hash) {
    throw new Error("Invalid configured provider address");
  }
  for(const n of [limits.requests,limits.durationMs])if(n!==null&&(!Number.isSafeInteger(n)||n<1))throw new Error("Invalid gateway budget");
  for(const n of [limits.inputBytes,limits.maxOutput])if(!Number.isSafeInteger(n)||n<1)throw new Error("Invalid gateway limit");
  for(const n of [limits.requestMs,limits.firstActivityMs,limits.idleActivityMs])if(n!==undefined&&(!Number.isSafeInteger(n)||n<1||n>2_147_483_647))throw new Error("Invalid gateway timeout");
  const upstream = upstreamUrl.href.replace(/\/+$/,"") + "/chat/completions";
  const token=randomBytes(32).toString("hex");
  const deadline=limits.durationMs===null?null:Date.now()+limits.durationMs;
  let requests=0,bytes=0,reserved=0,closed=false;
  let upstreamRequests=0;
  let providerRetries=0;
  let imageRequests=0;
  let restoredImages=0;
  let lastImageCount=0;
  let lastSource:"gateway"|"provider"|undefined;
  let imageAuthorized=false;
  let incompleteOutput=false;
  let truncatedRequests=0;
  let lastRequestedOutput:number|undefined;
  let lastFinishReason:string|undefined;
  let lastActivityAt:number|undefined;
  const actualUsage={requests:0,input:0,output:0,total:0};
  let failedBody: string | undefined;
  let previousExchange:{input:string;output:string;count:number}|undefined;
  let interruption: ModelInterruption | undefined;
  let lastStatus:number|undefined;
  let failure:string|undefined;
  let closing:Promise<void>|undefined;
  const active=new Set<AbortController>();
  const server=createServer(async(req,res)=>{
    const reject=(status:number,reason?:string,metadata?:{code?:unknown;param?:unknown})=>{
      lastStatus=status;failure=reason;
      lastSource=metadata?"provider":"gateway";
      if(!res.headersSent)res.writeHead(status,{"content-type":"application/json"});
      res.end(JSON.stringify({error:{message:reason ?? "Request rejected",code:metadata?.code,param:metadata?.param}}));
    };
    const actual=Buffer.from(req.headers.authorization??"");
    const expected=Buffer.from("Bearer "+token);
    if(actual.length!==expected.length||!timingSafeEqual(actual,expected))return reject(401);
    if(req.method!=="POST"||req.url!=="/v1/chat/completions")return reject(404);
    const rejectLimit=()=>reject(interruption?.category==="quota"?402:403,interruption?.message);
    const stopLocal=(category:"budget"|"time",message:string)=>{
      interruption={source:"gateway",category,status:category==="time"?504:429,message};
      return rejectLimit();
    };
    // Terminal limits are non-retryable to OpenCode. The original source and
    // status are retained separately for the desktop and subsequent relay calls.
    if(interruption)return rejectLimit();
    if(active.size){res.writeHead(409);res.end();return;}
    const turnTimeout = `本轮执行达到总时限（${(limits.durationMs??0)/1000} 秒）`;
    if(closed)return reject(403,"本地模型中转已关闭");
    if(deadline!==null&&Date.now()>=deadline)return stopLocal("time",turnTimeout);
    const requestBudgetUsed=()=>limits.requests!==null&&upstreamRequests>=limits.requests;
    if(requestBudgetUsed())return stopLocal("budget","本地 Gateway 的模型请求预算已用完");
    requests++;
    const controller=new AbortController();active.add(controller);
    const started=Date.now();
    const requestMs=limits.requestMs??Infinity;
    const remaining=deadline===null?Infinity:deadline-started;
    const total=Math.min(requestMs,remaining);
    const totalTimer=Number.isFinite(total)?setTimeout(()=>expire(remaining<=requestMs
      ?turnTimeout:`单次模型请求达到总时限（${requestMs/1000} 秒）`),Math.max(1,total)):undefined;
    let activityTimer:NodeJS.Timeout|undefined;
    function expire(message:string){
      if(controller.signal.aborted)return;
      interruption={source:"gateway",category:"time",status:504,message};
      controller.abort();
    }
    function armActivity(timeout:number|undefined,message:string){
      clearTimeout(activityTimer);
      if(timeout!==undefined)activityTimer=setTimeout(()=>expire(message),timeout);
    }
    const abortBody=()=>{if(!req.complete)req.destroy();};
    controller.signal.addEventListener("abort",abortBody,{once:true});
    res.once("close",()=>controller.abort());
    try{
      const chunks:Buffer[]=[];
      let requestBytes = 0;
      for await(const chunk of req.iterator({destroyOnReturn:false})){
        const b=Buffer.from(chunk);
        requestBytes+=b.length;
        bytes+=b.length;
        if(requestBytes>limits.inputBytes){
          req.resume();
          reject(413,`单次模型请求超过 ${limits.inputBytes} 字节的传输上限`);
          return;
        }
        chunks.push(b);
      }
      let body;
      try { body=JSON.parse(Buffer.concat(chunks).toString("utf8")); }
      catch { return reject(400,"模型网关收到无效 JSON"); }
      if(!body||body.model!==model||!Array.isArray(body.messages))return reject(400,"Model or messages do not match the selected profile");
      let imageCount=0, imageBytes=0, encodedImageBytes=0;
      const recovery=limits.vision?.recovery;
      const prompt=recovery?.prompt().trim()??"";
      const users=recovery?body.messages.filter((m:RelayMessage)=>m?.role==="user"):[];
      const latest=users.at(-1);
      const anchor=textMatches(latest,prompt)?latest:undefined;
      const original=recovery?.originalPrompt?.trim();
      const target=original && !recovery?.current
        ? users.slice(0,-1).reverse().find((m:RelayMessage)=>textMatches(m,original))??anchor
        : anchor;
      // Count only user-supplied matching content. A tool image is not a substitute.
      const present=new Map<string,number>();
      const targetHashes=new Map<unknown,string>();
      for(const message of body.messages){
        if(!Array.isArray(message?.content))continue;
        for(const item of message.content){
          if(item?.type!=="image_url")continue;
          if(!limits.vision) return reject(403,"本地 Gateway：当前模型视觉能力未确认或本轮不允许图片，请检查模型的视觉输入设置");
          const image=imageDataUri(item.image_url?.url);
          if(!image) return reject(400,"OpenCode 返回了非法或超限的图片负载");
          if(recovery && message.role==="user" && (!recovery.current || !anchor || message===anchor)){
            const key=digest(image.data);
            present.set(key,(present.get(key)??0)+1);
            if(message===target)targetHashes.set(item,key);
          }
          imageCount++;
          imageBytes+=image.bytes;
          encodedImageBytes+=image.data.length;
          if(imageCount>16 || imageBytes>MAX_CONTEXT_IMAGE_BYTES)return reject(413,"会话图片上下文超限，请新建会话");
        }
      }
      lastImageCount=imageCount;
      const missing=(recovery?.required??[]).filter(ref=>{
        const count=present.get(ref.sha256)??0;
        if(!count)return true;
        present.set(ref.sha256,count-1);
        return false;
      });
      if(missing.length && !anchor)
        return reject(400,"本地图片校验：未找到本轮用户消息，未向其他请求附加截图。请重新附图并提问");
      if(limits.vision && imageCount+missing.length < limits.vision.minImages)
        return reject(400,"本地图片校验：请求缺少图片上下文");
      if((imageCount||missing.length) && limits.vision?.authorize && !imageAuthorized){
        let allowed=false;
        try { allowed=await limits.vision.authorize(); } catch { /* Fail closed before upstream. */ }
        if(!allowed || controller.signal.aborted)return reject(403,"本地 Gateway：图片发送未授权或已取消");
        imageAuthorized=true;
      }
      if(missing.length){
        const parts=typeof target.content==="string"?[{type:"text",text:target.content}]:[...target.content];
        for(const ref of missing){
          let uri:string;
          try { uri=await ref.load(); }
          catch { return reject(400,"本地截图不可用或完整性检查失败，请在当前会话重新附图"); }
          const image=imageDataUri(uri);
          if(!image || image.mime!==ref.mime || digest(image.data)!==ref.sha256)
            return reject(400,"本地截图与会话记录不符，请在当前会话重新附图");
          imageBytes+=image.bytes;
          encodedImageBytes+=image.data.length;
          if(++imageCount>16 || imageBytes>MAX_CONTEXT_IMAGE_BYTES)
            return reject(413,"补回截图后超出图片传输限制");
          const restored={type:"image_url",image_url:{url:uri}};
          targetHashes.set(restored,ref.sha256);
          parts.push(restored);
        }
        // Keep attachment order even if the sidecar retained only picture #2.
        const slots:number[]=[];
        for(const ref of recovery!.required){
          const index=parts.findIndex(item=>targetHashes.get(item)===ref.sha256);
          if(index>=0){
            slots.push(index);
            targetHashes.delete(parts[index]);
          }
        }
        const ordered=slots.map(index=>parts[index]);
        slots.sort((a,b)=>a-b).forEach((slot,i)=>{parts[slot]=ordered[i];});
        target.content=parts;
        lastImageCount=imageCount;
      }
      if(!limits.allowTools && ((body.tools!==undefined && (!Array.isArray(body.tools)||body.tools.length!==0)) || (body.tool_choice!==undefined && body.tool_choice!=="none" && body.tool_choice!=="auto")))return reject(403);
      if(limits.allowTools && body.tools!==undefined && (!Array.isArray(body.tools)||body.tools.length>64))return reject(400,"Tool schema exceeds relay limits");
      for(const key of ["max_tokens","max_completion_tokens"]){
        if(body[key]!==undefined&&(!Number.isSafeInteger(body[key])||body[key]<1))return reject(400,"Invalid output token limit");
      }
      const max=Math.min(limits.maxOutput,body.max_tokens??limits.maxOutput,body.max_completion_tokens??limits.maxOutput);
      const kimi = /^(kimi-k3|kimi-k3\.1-pro)$/i.test(model);
      const outbound: Record<string, unknown> = {model,messages:body.messages,stream:body.stream===true};
      outbound[kimi || (body.max_completion_tokens !== undefined && body.max_tokens === undefined) ? "max_completion_tokens" : "max_tokens"] = max;
      for (const key of forwardedFields) {
        if (body[key] !== undefined && (key !== "stream_options" || outbound.stream)) outbound[key] = body[key];
      }
      if (limits.allowTools) {
        outbound.tools = body.tools;
        outbound.tool_choice = body.tool_choice;
      }
      if (limits.temperature !== undefined) outbound.temperature = limits.temperature;
      if (limits.reasoningEffort) outbound.reasoning_effort = limits.reasoningEffort;
      if (kimi) {
        for (const key of ["temperature","top_p","presence_penalty","frequency_penalty","thinking","reasoning"]) delete outbound[key];
        if (!["low","high","max"].includes(String(outbound.reasoning_effort))) outbound.reasoning_effort = "low";
      }
      const encoded = JSON.stringify(outbound);
      const forwardedBytes = Buffer.byteLength(encoded);
      if(missing.length && forwardedBytes>limits.inputBytes)return reject(413,"补回截图后超出单次模型请求的传输限制");
      restoredImages+=missing.length;
      // Preserve the existing conservative text estimate. Base64 characters are
      // transport bytes, while the provider tokenizes a bounded image separately.
      const billedInput = forwardedBytes - encodedImageBytes + imageCount*4096;
      const reservation = billedInput + max;
      const publishContext=(sample:ContextSample)=>{try{limits.onContext?.(sample);}catch{/* telemetry must not interrupt requests */}};
      const fingerprint=createHash("sha256").update(encoded).digest("hex");
      if(previousExchange?.input===fingerprint&&previousExchange.count>=6){
        interruption={source:"gateway",category:"loop",status:409,message:"模型反复发送相同请求并返回相同结果，已停止重复执行"};
        return rejectLimit();
      }
      const requestDeadline=started+total;
      let response: Response;
      let connectionRetries=0;
      for (;;) {
        if (requestBudgetUsed()) return stopLocal("budget","本地 Gateway 的模型请求预算已用完");
        if (limits.reserveTokens !== undefined && reserved + reservation > limits.reserveTokens)
          return stopLocal("budget","当前策略的本地 Token 预算不足，本次请求尚未发送");
        try { await limits.reserve?.(billedInput,max); }
        catch(error) { return stopLocal("budget",error instanceof ModelReservationDenied
          ? error.message : "本地无法记录在线请求预算，本次请求尚未发送"); }
        reserved += reservation;
        publishContext({input:Math.ceil(billedInput/2),output:0,source:"estimated"});
        controller.signal.throwIfAborted();
        if(failedBody===fingerprint)providerRetries++;
        failedBody=fingerprint;
        upstreamRequests++;
        lastRequestedOutput=max;
        lastFinishReason=undefined;
        if(imageCount)imageRequests++;
        armActivity(limits.firstActivityMs,`等待模型首次有效响应超时（${(limits.firstActivityMs??0)/1000} 秒）`);
        try{
          response=await (limits.request??fetch)(upstream,{
            method:"POST",headers:{"content-type":"application/json",...(endpoint.apiKey ? {authorization:"Bearer "+endpoint.apiKey} : {})},
            redirect:"error",signal:controller.signal,body:encoded,
          });
        }catch(error){
          if(!limits.retryConnection||connectionRetries||controller.signal.aborted||requestBudgetUsed()||Date.now()+1000>=requestDeadline)throw error;
          connectionRetries++;
          clearTimeout(activityTimer);
          await delay(1000,undefined,{signal:controller.signal});
          continue;
        }
        if(response.ok)break;
        const payload=await readError(response);
        const limit=classifyProviderLimit(response.status,payload);
        if(!limit){
          if(response.status<500)failedBody=undefined;
          const failure=providerError(payload,response.status);
          return reject(response.status,failure.message,failure);
        }
        const wait=retryAfterMs(response.headers.get("retry-after"),Date.now()) ??
          (response.headers.has("retry-after") ? Infinity : 1000);
        if ((limit.category==="request_rate"||limit.category==="token_rate") && providerRetries===0 &&
            !requestBudgetUsed() && wait<=10_000 && Date.now()+wait<requestDeadline) {
          clearTimeout(activityTimer);
          await delay(wait,undefined,{signal:controller.signal});
          continue;
        }
        interruption=limit;
        return rejectLimit();
      }
      lastStatus=response.status;
      lastSource="provider";
      failure=undefined;
      incompleteOutput=false;
      res.writeHead(response.status,{"content-type":response.headers.get("content-type")??"application/json"});
      if(response.body){
        let outputBytes=0;
        const isSse=(response.headers.get("content-type")??"").includes("text/event-stream");
        const responseLimit = isSse
          ? Math.min(MAX_SSE_RESPONSE_BYTES, Math.max(MAX_JSON_RESPONSE_BYTES, max * SSE_BYTES_PER_OUTPUT_TOKEN))
          : MAX_JSON_RESPONSE_BYTES;
        const decoder=new StringDecoder("utf8");
        const evidence=createHash("sha256");
        let observed=false;
        let pending="";
        let pendingBytes=0;
        let responseTruncated=false;
        // Only buffer non-streaming responses, bounded by MAX_JSON_RESPONSE_BYTES.
        const jsonChunks:Buffer[]=[];
        let requestUsage:ReturnType<typeof readUsage>;
        const bounded=new Transform({transform(chunk:Buffer,_encoding,callback){
          const rejectOutput = (message:string) => {
            responseTruncated = true;
            incompleteOutput = true;
            callback(new Error(message));
          };
          outputBytes+=chunk.length;
          if(outputBytes>responseLimit)return rejectOutput("Gateway response exceeds byte limit");
          if(!isSse)jsonChunks.push(chunk);
          if(isSse){
            for(let start=0; start<chunk.length;){
              const newline=chunk.indexOf(10,start);
              const end=newline===-1?chunk.length:newline;
              pendingBytes+=end-start;
              if(pendingBytes>MAX_SSE_LINE_BYTES)return rejectOutput("Gateway SSE line exceeds byte limit");
              const part=chunk.subarray(start,end);
              if(newline===-1){
                pending+=decoder.write(part);
                break;
              }
              const event=modelEvent(pending+decoder.end(part));
              pending="";
              pendingBytes=0;
              start=newline+1;
              if(event.usage)requestUsage=event.usage;
              if(event.finishReason)lastFinishReason=event.finishReason;
              if(event.incomplete){responseTruncated=true;incompleteOutput=true;}
              if(event.activity){
                lastActivityAt=Date.now();
                observed=true;
                evidence.update(event.evidence);
                armActivity(limits.idleActivityMs,`模型输出已中断，连续 ${(limits.idleActivityMs??0)/1000} 秒没有有效输出`);
              }
            }
          }
          callback(null,chunk);
        }});
        try {
          await pipeline(Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0]),bounded,res,{signal:controller.signal});
        } finally {
          if(responseTruncated){truncatedRequests++;previousExchange=undefined;}
        }
        if(!isSse || pendingBytes){
          const tail=modelEvent(isSse ? pending+decoder.end() : "data: "+Buffer.concat(jsonChunks).toString("utf8"));
          requestUsage=tail.usage??requestUsage;
          lastFinishReason=tail.finishReason??lastFinishReason;
          if(tail.incomplete&&!responseTruncated){incompleteOutput=true;truncatedRequests++;}
          if(tail.activity){observed=true;evidence.update(tail.evidence);lastActivityAt=Date.now();}
        }
        if(requestUsage){
          publishContext({...requestUsage,source:"provider"});
          actualUsage.requests++;
          actualUsage.input+=requestUsage.input;
          actualUsage.output+=requestUsage.output;
          actualUsage.total+=requestUsage.total;
        }
        if(observed&&!incompleteOutput){
          const output=evidence.digest("hex");
          previousExchange={input:fingerprint,output,count:previousExchange?.input===fingerprint&&previousExchange.output===output?previousExchange.count+1:1};
        }else previousExchange=undefined;
      }
      else res.end();
      failedBody=undefined;
    }catch{if(!res.headersSent)reject(interruption?.category==="time"?504:502,interruption?.message??(controller.signal.aborted ? "模型请求已取消" : "无法连接配置的供应商"));else res.destroy();}
    finally{clearTimeout(totalTimer);clearTimeout(activityTimer);controller.signal.removeEventListener("abort",abortBody);active.delete(controller);}
  });
  server.requestTimeout=30000;
  await new Promise<void>((resolve,reject)=>{server.once("error",reject);server.listen(0,"127.0.0.1",()=>{server.removeListener("error",reject);resolve();});});
  const address=server.address();
  if(!address||typeof address==="string")throw new Error("Gateway address unavailable");
  return {port:address.port,token,deadline,usage:()=>({requests,upstreamRequests,providerRetries,imageRequests,restoredImages,lastImageCount,lastSource,bytes,reserved,lastStatus,
    failure,interruption,incompleteOutput,truncatedRequests,lastRequestedOutput,lastFinishReason,lastActivityAt,actualUsage:{...actualUsage}}),close:()=>closing??=(async()=>{
    closed=true;for(const c of active)c.abort();
    await new Promise<void>((resolve,reject)=>{server.close(e=>e?reject(e):resolve());server.closeAllConnections();});
  })()};
}

function readUsage(value:unknown){
  if(!value||typeof value!=="object")return;
  const usage=value as Record<string,unknown>;
  const input=usage.prompt_tokens,output=usage.completion_tokens,total=usage.total_tokens;
  if(typeof input!=="number"||typeof output!=="number"||!Number.isSafeInteger(input)||!Number.isSafeInteger(output)||input<0||output<0)return;
  return {input,output,total:typeof total==="number"&&Number.isSafeInteger(total)&&total>=0?total:input+output};
}

function modelEvent(line:string){
  const none={activity:false,incomplete:false,evidence:"",finishReason:undefined as string|undefined,usage:undefined as ReturnType<typeof readUsage>};
  if(!line.startsWith("data:"))return none;
  try{
    const value=JSON.parse(line.slice(5)) as {choices?:Array<{delta?:Record<string,unknown>;message?:Record<string,unknown>;finish_reason?:string}>;usage?:unknown};
    const usage=readUsage(value?.usage);
    if(!Array.isArray(value?.choices))return {...none,usage};
    const evidence=value.choices.flatMap(choice=>{
      const delta=choice?.delta??choice?.message;
      if(!delta)return [];
      const text=[delta.content,delta.reasoning_content,delta.reasoning,delta.thinking].filter(item=>typeof item==="string"&&item.trim().length>0);
      return [...text,...(Array.isArray(delta.tool_calls)?delta.tool_calls.flatMap(tool=>[tool?.function?.name,tool?.function?.arguments]
        .filter(item=>typeof item==="string"&&item.length>0)):[])];
    }).join("\0");
    const finishReason=value.choices.find(choice=>choice?.finish_reason==="length")?.finish_reason??value.choices.find(choice=>typeof choice?.finish_reason==="string")?.finish_reason;
    return {activity:!!evidence,evidence,incomplete:finishReason==="length",finishReason,usage};
  }catch{return none;}
}
