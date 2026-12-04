import {net,session,safeStorage,type Session,type WebContents} from "electron";
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {createHash,randomUUID,X509Certificate} from "node:crypto";
import {lstat,readFile,rename,unlink,writeFile} from "node:fs/promises";
import {existsSync} from "node:fs";
import type {Readable} from "node:stream";
import {getCACertificates} from "node:tls";
import path from "node:path";
import {Agent,ProxyAgent,request} from "undici";
import {defaultNetworkSettings,loopback,privateHost,parseNetworkSettings,selectNetworkRoute,type NetworkScope,type NetworkSettings,type NetworkRoute} from "./networkPolicy";

const exec=promisify(execFile);
function bodyStream(stream:Readable):ReadableStream<Uint8Array> {
  const body=stream[Symbol.asyncIterator]();
  let ended=false;
  // Undici may emit an abort between cancellation and the iterator's first pull.
  // The iterator delivers read failures to the consumer when the body is active.
  stream.on("error",()=>{});
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const next=await body.next();
        if(ended)return;
        if(next.done){ended=true;controller.close();}
        else controller.enqueue(next.value);
      }catch(error){
        if(!ended){ended=true;controller.error(error);}
      }
    },
    cancel(){
      // Set the terminal state before destroying the Node stream. Its pending
      // read must never close or error a web controller that was cancelled.
      ended=true;
      stream.destroy();
    },
  });
}

export async function systemProxy(key="HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings") {
  if(process.platform!=="win32")return undefined;
  const registry=path.join(process.env.SystemRoot||"C:\\Windows","System32","reg.exe");
  try{
    const {stdout}=await exec(registry,["query",key],
      {windowsHide:true,timeout:3000,maxBuffer:64_000});
    const value=(name:string)=>new RegExp("^\\s*"+name+"\\s+REG_\\w+\\s+(.*?)\\s*$","mi").exec(stdout)?.[1]??"";
    return {enabled:Number(value("ProxyEnable"))===1,server:value("ProxyServer"),bypass:value("ProxyOverride")};
  }catch{return undefined;}
}

async function readCa(file:string) {
  if(!file)return undefined;
  const info=await lstat(file);
  if(!info.isFile()||!info.size||info.size>256*1024)throw new Error("CA 文件不可用或过大");
  const contents=await readFile(file,"utf8");
  const certificates=contents.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g);
  if(!certificates?.length||certificates.length>32||certificates.some(text=>!new X509Certificate(text).ca))
    throw new Error("请选择经过授权的 PEM CA 证书");
  return certificates;
}

function protectAvailable() {
  return safeStorage.isEncryptionAvailable() &&
    (process.platform!=="linux"||safeStorage.getSelectedStorageBackend()!=="basic_text");
}

function statusMessage(error:unknown){
  const cause=error as {code?:string;message?:string;cause?:{code?:string;message?:string}};
  const value=[cause?.code,cause?.message,cause?.cause?.code,cause?.cause?.message].join(" ");
  if(/407|PROXY_AUTH|INVALID_AUTH_CREDENTIALS/.test(value))return "HTTP 407：代理认证失败";
  if(/CERT_|CERTIFICATE|SELF_SIGNED|UNABLE_TO_VERIFY|ERR_TLS|DEPTH_ZERO/.test(value))return "TLS 证书校验失败";
  if(/ENOTFOUND|EAI_AGAIN|NAME_NOT_RESOLVED/.test(value))return "DNS 解析失败";
  if(/TIMEOUT|TIMED_OUT|Timeout|abort/i.test(value))return "网络请求超时或已取消";
  return "连接失败，请检查当前网络路由及代理";
}

export class NetworkClient {
  private settings=defaultNetworkSettings;
  private password="";
  private started?:Promise<void>;
  private saving?:Promise<unknown>;
  private windows?:Awaited<ReturnType<typeof systemProxy>>;
  private queried=0;
  constructor(private readonly directory:string,private readonly readSystemProxy:()=>ReturnType<typeof systemProxy>=systemProxy){}

  private async load(){
    const file=path.join(this.directory,"network-settings.json");
    if(!existsSync(file))return;
    const info=await lstat(file);
    if(!info.isFile()||info.size>128000)throw new Error("网络设置文件无效");
    const saved=JSON.parse(await readFile(file,"utf8"));
    this.settings=parseNetworkSettings(saved.settings);
    if(saved.password){
      if(!protectAvailable())throw new Error("系统凭据保护不可用，请重新输入代理密码");
      this.password=safeStorage.decryptString(Buffer.from(saved.password,"base64"));
    }
  }
  private ready(){return this.started??=this.load();}
  async snapshot(){
    await this.ready();
    return {...this.settings,passwordConfigured:!!this.password};
  }
  async configure(input:unknown,action:unknown,password:unknown){
    if(this.saving)throw new Error("正在保存网络设置");
    const operation=this.save(input,action,password);
    this.saving=operation;
    try{return await operation;}finally{this.saving=undefined;}
  }
  private async save(input:unknown,action:unknown,password:unknown){
    // A valid save can repair an unreadable prior credential without falling back to plaintext.
    await this.ready().catch(()=>{});
    const settings=parseNetworkSettings(input);
    if(settings.customCa)await readCa(settings.customCa);
    if(action!=="keep"&&action!=="set"&&action!=="clear")throw new Error("无效代理凭据操作");
    if(action==="set"&&(typeof password!=="string"||!password||password.length>2048||/[\r\n\0]/.test(password)))
      throw new Error("无效代理密码");
    if(action==="keep"&&this.password&&(settings.proxyUrl!==this.settings.proxyUrl||
        settings.username!==this.settings.username||settings.domain!==this.settings.domain))
      throw new Error("代理地址或身份已变更，请清除或重新输入密码");
    const secret=action==="set"?String(password):action==="keep"?this.password:"";
    if(secret&&!protectAvailable())throw new Error("系统凭据保护不可用，未保存密码");
    const file=path.join(this.directory,"network-settings.json");
    const temporary=file+"."+randomUUID()+".tmp";
    try{
      await writeFile(temporary,JSON.stringify({settings,password:secret?safeStorage.encryptString(secret).toString("base64"):""}),
        {flag:"wx",mode:0o600});
      await rename(temporary,file);
    }finally{await unlink(temporary).catch(()=>{});}
    this.settings=settings;
    this.password=secret;
    this.started=Promise.resolve();
    this.queried=0;
    return this.snapshot();
  }

  private async route(url:URL,scope:NetworkScope,ollama=false):Promise<{route:NetworkRoute;settings:NetworkSettings}>{
    if(loopback(url.hostname))return {route:selectNetworkRoute(url,scope,defaultNetworkSettings,{}),settings:defaultNetworkSettings};
    try{await this.ready();}catch(error){
      if(ollama&&privateHost(url.hostname))return {
        route:selectNetworkRoute(url,scope,defaultNetworkSettings,{},undefined,true),settings:defaultNetworkSettings,
      };
      throw error;
    }
    const settings=this.settings;
    if((settings.mode==="auto"||settings.mode==="system")&&Date.now()-this.queried>=3000){
      this.windows=await this.readSystemProxy();
      this.queried=Date.now();
    }
    return {route:selectNetworkRoute(url,scope,settings,process.env,this.windows,ollama),settings};
  }

  async scriptEnvironment(project?:string):Promise<Record<string,string>>{
    try{
      const url=new URL("https://example.invalid");
      const {route,settings}=await this.route(url,project?"projectTools":"scripts");
      if(project&&!settings.toolProjects.includes(project))return {};
      if(!route.proxy || route.proxy.username || route.proxy.password || settings.auth!=="none")return {};
      return {HTTP_PROXY:route.proxy.origin,HTTPS_PROXY:route.proxy.origin,
        NO_PROXY:["localhost","127.0.0.1","::1",settings.bypass].filter(Boolean).join(",")};
    }catch{return {};}
  }

  async configureWebsite(origin:string,isolated:Session,contents:WebContents){
    const {route,settings}=await this.route(new URL(origin),"websites");
    const proxy=route.proxy;
    if(!proxy){await isolated.setProxy({mode:"direct"});return;}
    const configured=proxy.origin===settings.proxyUrl;
    const username=decodeURIComponent(proxy.username)||(configured?settings.username:"");
    const secret=proxy.username?decodeURIComponent(proxy.password):configured?this.password:"";
    const port=Number(proxy.port||(proxy.protocol==="https:"?443:80));
    if(settings.auth==="ntlm"&&!username)isolated.allowNTLMCredentialsForDomains(proxy.hostname);
    let attempted=false;
    contents.on("login",(event,_details,challenge,callback)=>{
      event.preventDefault();
      const scheme=challenge.scheme.toLowerCase();
      if(attempted||!challenge.isProxy||challenge.host.toLowerCase()!==proxy.hostname.toLowerCase()||challenge.port!==port||
        !username||!secret||!(scheme==="basic"||scheme==="ntlm")||
        (settings.auth!=="auto"&&settings.auth!==scheme&&!(scheme==="basic"&&proxy.username))) {callback();return;}
      attempted=true;
      callback(scheme==="ntlm"&&configured&&settings.domain?settings.domain+"\\"+username:username,secret);
    });
    await isolated.setProxy({mode:"fixed_servers",proxyRules:proxy.origin});
  }

  fetchFor(scope:NetworkScope,ollama=false):typeof fetch {
    return async(input,init)=>{
      if(input instanceof Request)throw new Error("网络客户端需要显式 URL");
      const url=new URL(input);
      const {route,settings}=await this.route(url,scope,ollama);
      return this.transport(url,init??{},route.proxy,settings,scope==="models"&&init?.method==="POST"&&url.pathname.endsWith("/chat/completions"));
    };
  }

  async diagnose(scope:NetworkScope,address:string,ollama=false){
    const start=Date.now();
    const url=new URL(address);
    const {route,settings}=await this.route(url,scope,ollama);
    try{
      const response=await this.transport(url,{method:"HEAD",redirect:"manual",signal:AbortSignal.timeout(settings.connectSeconds*1000)},
        route.proxy,settings);
      await response.body?.cancel();
      return {source:route.source,auth:route.proxy?settings.auth:"none",status:response.status,
        tls:url.protocol==="https:",elapsed_ms:Date.now()-start,
        ...(response.status===403?{error:"HTTP 403：目标访问权限不足"}:response.status===407?{error:"HTTP 407：代理认证失败"}:{})};
    }catch(error){return {source:route.source,auth:settings.auth,status:0,tls:false,elapsed_ms:Date.now()-start,error:statusMessage(error)};}
  }

  private async transport(url:URL,init:RequestInit,proxy:URL|undefined,settings:NetworkSettings,modelStream=false):Promise<Response> {
    const headers=new Headers(init.headers);
    headers.delete("Proxy-Authorization");
    headers.set("Accept-Encoding","identity");
    if(url.hostname==="api.github.com"&&!headers.has("User-Agent"))headers.set("User-Agent","Local-Coding-Agent");
    const customCa=await readCa(settings.customCa).catch(()=>{throw new Error("TLS 证书文件校验失败");});
    if(proxy && (settings.auth==="ntlm" || settings.auth==="auto" && process.platform==="win32" && !proxy.username && !this.password)){
      if(process.platform!=="win32")throw new Error("NTLM 集成认证需要 Windows");
      if(customCa)throw new Error("NTLM 使用 Windows 系统 CA，请将获准 CA 安装到系统信任库");
      if(url.hostname===proxy.hostname)throw new Error("NTLM 代理主机不能同时作为此请求的目标");
      return this.windowsRequest(url,init,headers,proxy,settings);
    }
    const timeout=settings.connectSeconds*1000;
    const ca=[...new Set([...getCACertificates("default"),...getCACertificates("system"),...(customCa??[])])];
    const envUser=decodeURIComponent(proxy?.username??"");
    const envPassword=decodeURIComponent(proxy?.password??"");
    const username=envUser||(proxy?.origin===settings.proxyUrl?settings.username:"");
    const password=envUser?envPassword:proxy?.origin===settings.proxyUrl?this.password:"";
    const auth=proxy&&(settings.auth==="basic"||settings.auth==="auto"||!!envUser)&&username
      ? "Basic "+Buffer.from(username+":"+password).toString("base64") : undefined;
    if(proxy&&settings.auth==="basic"&&!auth)throw new Error("未为当前代理地址配置 Basic 身份");
    const tls={ca,timeout,rejectUnauthorized:true};
    const dispatcher=proxy?new ProxyAgent({uri:proxy.origin,token:auth,requestTls:tls,proxyTls:tls})
      :new Agent({connect:tls});
    try{
      if(init.body!=null&&typeof init.body!=="string"&&!Buffer.isBuffer(init.body))
        throw new Error("不支持的请求体类型");
      const reply=await request(url,{dispatcher,method:(init.method??"GET") as "GET",
        headers:Object.fromEntries(headers.entries()),body:init.body,signal:init.signal??undefined,
        headersTimeout:modelStream?0:timeout,bodyTimeout:modelStream?0:settings.idleSeconds*1000});
      const outputHeaders=new Headers();
      for(const [key,value] of Object.entries(reply.headers)){
        if(Array.isArray(value))for(const item of value)outputHeaders.append(key,item);
        else if(value!==undefined)outputHeaders.set(key,value);
      }
      const noBody=init.method==="HEAD"||[204,205,304].includes(reply.statusCode);
      if(noBody)await reply.body.dump();
      if(init.redirect!=="manual"&&reply.statusCode>=300&&reply.statusCode<400&&reply.statusCode!==304){
        await reply.body.dump();
        throw new Error("不允许此请求重定向");
      }
      reply.body.once("close",()=>void dispatcher.close().catch(()=>{}));
      if(noBody)void dispatcher.close().catch(()=>{});
      return new Response(noBody?null:bodyStream(reply.body),{status:reply.statusCode,headers:outputHeaders});
    }catch(error){
      void dispatcher.destroy().catch(()=>{});
      throw new Error(statusMessage(error));
    }
  }

  private async windowsRequest(url:URL,init:RequestInit,headers:Headers,proxy:URL,cfg:NetworkSettings){
    const tag=createHash("sha256").update(JSON.stringify([proxy.origin,cfg.auth,cfg.username,cfg.domain,this.password])).digest("hex");
    const isolated=session.fromPartition("lca-proxy-"+tag,{cache:false});
    await isolated.setProxy({mode:"fixed_servers",proxyRules:proxy.origin});
    isolated.allowNTLMCredentialsForDomains(cfg.username?"":proxy.hostname);
    return new Promise<Response>((resolve,reject)=>{
      const client=net.request({url:url.href,session:isolated,method:init.method??"GET",redirect:"manual"});
      let attempted=false;
      const port=Number(proxy.port||(proxy.protocol==="https:"?443:80));
      const abort=()=>client.abort();
      init.signal?.addEventListener("abort",abort,{once:true});
      const deadline=setTimeout(()=>{abort();reject(new Error("网络连接超时"));},cfg.connectSeconds*1000);
      client.on("login",(challenge,respond)=>{
        if(!challenge.isProxy||challenge.host.toLowerCase()!==proxy.hostname.toLowerCase()||challenge.port!==port||attempted){
          respond();return;
        }
        attempted=true;
        const scheme=challenge.scheme.toLowerCase();
        const identity=proxy.origin===cfg.proxyUrl&&cfg.username ? (cfg.domain?cfg.domain+"\\"+cfg.username:cfg.username) : "";
        if(identity&&["ntlm","negotiate"].includes(scheme))respond(identity,this.password);
        else if(cfg.auth==="auto"&&scheme==="basic"&&identity)respond(identity,this.password);
        else respond();
      });
      client.on("redirect",(status,_method,location,incoming)=>{
        clearTimeout(deadline);
        if(init.redirect==="manual"){
          const mapped=new Headers();
          for(const [key,values] of Object.entries(incoming))if(values)for(const value of values)mapped.append(key,value);
          mapped.set("location",location);
          resolve(new Response(null,{status,headers:mapped}));
        }else reject(new Error("不允许此请求重定向"));
        abort();
      });
      client.on("response",response=>{
        clearTimeout(deadline);
        const mapped=new Headers();
        for(const [key,value] of Object.entries(response.headers)){
          if(Array.isArray(value))for(const item of value)mapped.append(key,item);
          else if(value!==undefined)mapped.set(key,String(value));
        }
        const noBody=init.method==="HEAD"||[204,205,304].includes(response.statusCode);
        const stream=response as unknown as Readable;
        if(noBody)stream.resume();
        resolve(new Response(noBody?null:bodyStream(stream),{status:response.statusCode,headers:mapped}));
      });
      client.on("abort",()=>reject(new Error("网络请求已取消")));
      client.on("error",error=>reject(new Error(statusMessage(error))));
      client.on("close",()=>{clearTimeout(deadline);init.signal?.removeEventListener("abort",abort);});
      for(const [key,value] of headers.entries())client.setHeader(key,value);
      if(init.signal?.aborted){abort();return;}
      if(typeof init.body==="string"||Buffer.isBuffer(init.body))client.write(init.body);
      client.end();
    });
  }
}
