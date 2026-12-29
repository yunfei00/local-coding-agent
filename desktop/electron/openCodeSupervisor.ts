import { imageDataUri, MAX_IMAGES, MAX_TURN_IMAGE_BYTES } from "./visionInput";
import {buildLocalModelConfig, type LocalModelProfile} from "./openCodeModelConfig";
import { spawn, ChildProcess } from "node:child_process";
import { randomBytes, createHash } from "node:crypto";
import { existsSync } from "node:fs";
import {confirmedHostExit, OwnedCleanupError} from "./ownedEngineLifecycle";
import { readFile, mkdir } from "node:fs/promises";
import path from "node:path";

const DEFAULT_HASH = "98cb0aa854c7c015cf6febafa7afb872c359bfe5a823a526f3b4fd347a9e9677";
export type OpenCodeSupervisorOptions = {
  configContent?: string;
  allowPrompt?: boolean;
  expectedVersion?: string[];
  binarySha256?: string;
  cwd?: string;
  compatibilityProbe?: boolean;
  maxContextBytes?: number;
  toolProxyEnvironment?: Record<string,string>;
  shellPlugin?: boolean;
};
export class OpenCodeSupervisor {
  private child?: ChildProcess;
  private hostProof?: {file:string;token:string};
  private hostClosed = false;
  private cleanup?: Promise<void>;
  private origin?: string;
  private password?: string;
  private localChat = false;
  private fixtureTools = false;
  private starting = false;
  private stopping = false;
  private lastExit?: string;
  private options: OpenCodeSupervisorOptions = {};
  async start(binary: string, isolatedRoot: string, localOrOptions?: {profile:LocalModelProfile;gateway:{port:number;token:string};fixtureTools?:boolean} | OpenCodeSupervisorOptions): Promise<void> {
    if (this.child || this.starting || this.stopping) throw new Error("Sidecar already owned");
    this.starting = true;
    this.lastExit=undefined;
    const local = localOrOptions && "profile" in localOrOptions ? localOrOptions as {profile:LocalModelProfile;gateway:{port:number;token:string};fixtureTools?:boolean} : undefined;
    const options = localOrOptions && !("profile" in localOrOptions) ? localOrOptions as OpenCodeSupervisorOptions : {};
    this.options = options;
    try {
      if (process.platform !== "win32") throw new Error("Windows sidecar required");
      if (!path.isAbsolute(binary) || !path.isAbsolute(isolatedRoot)) throw new Error("Absolute paths required");
      const expectedHash = options.binarySha256 ?? DEFAULT_HASH;
      if (createHash("sha256").update(await readFile(binary)).digest("hex") !== expectedHash) throw new Error("Sidecar checksum mismatch");
      await mkdir(isolatedRoot, {recursive:true});
      const config = local ? buildLocalModelConfig(local.profile,local.gateway,local.fixtureTools===true) : (options.configContent ? JSON.parse(options.configContent) : {providers:{},policies:[{action:"provider.use",resource:"*",effect:"deny"}]});
      this.localChat = !!local || options.allowPrompt === true;
      this.fixtureTools = local?.fixtureTools===true;
      const password = randomBytes(32).toString("hex");
      this.password = password;
      const env: NodeJS.ProcessEnv = {};
      for (const key of ["SystemRoot","WINDIR","PATH","TEMP","TMP","COMSPEC","PATHEXT","USERPROFILE","LOCALAPPDATA","APPDATA","ProgramFiles","ProgramFiles(x86)"]) if (process.env[key]) env[key] = process.env[key];
      for(const key of ["HTTP_PROXY","HTTPS_PROXY","ALL_PROXY","NO_PROXY"]){
        const value=options.toolProxyEnvironment?.[key];
        if(value)env[key]=value;
      }
      const configContent = JSON.stringify(config);
      Object.assign(env, {OPENCODE_TEST_HOME:isolatedRoot, OPENCODE_CONFIG_DIR:path.join(isolatedRoot,"config"),
        XDG_CONFIG_HOME:path.join(isolatedRoot,"config"), XDG_DATA_HOME:path.join(isolatedRoot,"data"),
        XDG_CACHE_HOME:path.join(isolatedRoot,"cache"), XDG_STATE_HOME:path.join(isolatedRoot,"state"),
        OPENCODE_PASSWORD:password, OPENCODE_DISABLE_MODELS_FETCH:"1", OPENCODE_DISABLE_PROJECT_CONFIG:"1",
        OPENCODE_DISABLE_CLAUDE_CODE:"1", OPENCODE_CONFIG_CONTENT:configContent});
      const serveCwd = options.cwd ?? isolatedRoot;
      const root=path.resolve(__dirname,"../..");
      const packaged=process.resourcesPath && path.join(process.resourcesPath,"agent","lca-agent.exe");
      const executable=process.env.LCA_AGENT_EXECUTABLE || (packaged && existsSync(packaged) ? packaged : undefined);
      const python=process.env.LCA_PYTHON || path.join(root,".venv","Scripts","python.exe");
      const ownerToken=randomBytes(16).toString("hex");
      const receipts=path.join(isolatedRoot,"owned-processes");
      await mkdir(receipts,{recursive:true});
      const receipt=path.join(receipts,ownerToken+".json");
      const hostArgs=executable?["--opencode-host"]:["-m","agent.tools.opencode_host"];
      hostArgs.push("--binary",binary,"--cwd",serveCwd,"--receipt",receipt,"--token",ownerToken,"--owner-pid",String(process.pid));
      // The helper must assign the suspended native process to its Job before
      // resuming it. EOF is a liveness signal, not proof of an empty Job.
      const child=spawn(executable||python,hostArgs,{cwd:executable?path.dirname(executable):root,
        env:{...env,PYTHONUTF8:"1",PYTHONUNBUFFERED:"1"},windowsHide:true,stdio:["pipe","pipe","pipe"]});
      this.child=child;
      this.hostProof={file:receipt,token:ownerToken};
      this.hostClosed=false;
      child.stdin?.on("error",()=>{/* The owner may already be exiting. Receipt still required. */});
      child.stderr?.resume();
      child.on("error",()=>{this.origin=undefined;});
      child.once("close",(code,signal)=>{if(this.child===child){
        this.lastExit=signal??String(code??"unknown");this.hostClosed=true;this.origin=undefined;this.password=undefined;
      }});
      const origin = await new Promise<string>((resolve,reject)=>{
        let buffer="";
        const timer=setTimeout(()=>finish(new Error("Sidecar readiness timeout")),30000);
        const onError=()=>finish(new Error("Sidecar startup failed"));
        const onExit=()=>finish(new Error("Sidecar exited before readiness"));
        const onData=(chunk:Buffer)=>{
          buffer=(buffer+chunk.toString()).slice(-4096);
          const match=buffer.match(/http:\/\/127\.0\.0\.1:(\d+)/);
          if(match && Number(match[1])>0 && Number(match[1])<=65535) finish(undefined,match[0]);
        };
        function finish(error?:Error,url?:string){
          clearTimeout(timer);child.removeListener("error",onError);child.removeListener("close",onExit);child.stdout?.removeListener("data",onData);
          child.stdout?.resume();
          if(error) reject(error); else resolve(url!);
        }
        child.once("error",onError);child.once("close",onExit);child.stdout?.on("data",onData);
      });
      if(this.child!==child || this.hostClosed) throw new Error("Sidecar exited");
      this.origin=origin;
      const unauth=await fetch(origin+"/api/info",{redirect:"error",signal:AbortSignal.timeout(8000)});
      await unauth.body?.cancel();
      if(unauth.status!==401) throw new Error("Sidecar authentication missing");
      const info=await this.request("/api/info") as {version?:string};
      const allowedVersions = options.expectedVersion ?? ["2.2.6","v2.2.6","opencode v2.2.6"];
      if(!allowedVersions.includes(info.version ?? "")) throw new Error("Sidecar version mismatch");
    } catch(error) { await this.stop(); throw error; }
    finally { this.starting=false; }
  }
  private headers(): Record<string,string> {
    if(!this.origin || !this.password || this.stopping) throw new Error("Sidecar unavailable");
    return {authorization:"Basic "+Buffer.from("opencode:"+this.password).toString("base64")};
  }
  async request(route:string,method="GET",body?:unknown):Promise<unknown>{
    const session = /^\/api\/session\/([A-Za-z0-9_-]+)(\/interrupt|\/prompt|\/model|\/context|\/compact)?$/.exec(route);
    const approval = /^\/api\/session\/[A-Za-z0-9_-]+\/permission\/per[A-Za-z0-9_-]+\/reply$/.test(route);
    const probePermission = this.options.compatibilityProbe === true && /^\/api\/session\/[A-Za-z0-9_-]+\/permission$/.test(route);
    const probeCompaction = this.options.compatibilityProbe === true && session?.[2] === "/compact";
    const promptAllowed = this.localChat || this.options.allowPrompt === true;
    const privateContext = method === "GET" && session?.[2] === "/context" && this.options.allowPrompt === true;
    // Managed-inventory routes are bound to this runtime's own project directory. They
    // never accept a caller-supplied location, so a compromised renderer cannot read or
    // mutate another project's MCP state through the sidecar.
    const managed = this.options.allowPrompt === true && !!this.options.cwd;
    const locationQuery = "?"+new URLSearchParams({"location[directory]":this.options.cwd ?? ""}).toString();
    const mcpInventory = managed && method==="GET" && route==="/api/mcp"+locationQuery;
    const mcpResources = managed && method==="GET" && route==="/api/mcp/resource"+locationQuery;
    const skillInventory = managed && method==="GET" && route==="/api/skill"+locationQuery;
    const pluginInventory = managed && this.options.shellPlugin === true && method==="GET" && route==="/api/plugin"+locationQuery;
    const mcpAdmin = managed && route.endsWith(locationQuery) &&
      /^\/api\/experimental\/mcp\/[A-Za-z0-9_-]{1,80}(?:\/(?:connect|disconnect))?$/.test(route.slice(0,-locationQuery.length));
    const allowed = mcpInventory || mcpResources || skillInventory || pluginInventory || mcpAdmin ||
      (method==="GET" && (route==="/api/info" || route==="/api/session" || route==="/api/session/active" || (session && !session[2] && session[1]))) ||
      privateContext || (method==="POST" && (route==="/api/session" || (session && (session[2]==="/interrupt" || (promptAllowed && session[2]==="/prompt"))))) ||
      (this.options.allowPrompt === true && (
        ((method==="DELETE" || method==="PATCH") && !!session && !session[2]) ||
        (method==="POST" && (approval || probePermission || probeCompaction || session?.[2]==="/model"))));
    if(!allowed) throw new Error("Route not allowed");
    if(method==="POST" && route==="/api/session"){
      const input=body as {title?:unknown;permissions?:unknown;location?:{directory?:unknown}}|undefined;
      if(typeof input?.title!=="string" || !Array.isArray(input.permissions)) throw new Error("Invalid session create request");
      if(this.options.allowPrompt !== true){
        if(JSON.stringify(input.permissions)!==JSON.stringify([{action:"*",resource:"*",effect:"deny"}])) throw new Error("Only deny-all diagnostic sessions allowed");
        body={title:input.title,permissions:[{action:"*",resource:"*",effect:"deny"},...(this.fixtureTools?[{action:"read",resource:"seed.txt",effect:"allow"},{action:"read",resource:"add.cjs",effect:"allow"},{action:"edit",resource:"add.cjs",effect:"allow"},{action:"edit",resource:"result.txt",effect:"allow"},{action:"shell",resource:"echo P2_SHELL_CHECK",effect:"allow"},{action:"shell",resource:"git status --short",effect:"allow"},{action:"shell",resource:"git diff -- add.cjs",effect:"allow"}]:[])]};
      } else {
        if (input.location && (typeof input.location.directory !== "string" || !path.isAbsolute(input.location.directory)
          || !this.options.cwd || path.relative(this.options.cwd,input.location.directory) !== "")) {
          throw new Error("Invalid project location");
        }
        body={title:input.title,permissions:input.permissions,...(input.location ? {location:input.location} : {})};
      }
    } else if (method==="POST" && probePermission) {
      body={action:"edit",resources:["compatibility.txt"]};
    } else if (method==="PATCH") {
      const input=body as {permissions?:unknown}|undefined;
      if (!Array.isArray(input?.permissions)) throw new Error("Invalid session permissions");
      body={permissions:input.permissions};
    } else if (method==="POST" && session?.[2]==="/model") {
      const model=(body as {model?:{id?:unknown;providerID?:unknown}}|undefined)?.model;
      if (typeof model?.id !== "string" || typeof model.providerID !== "string") throw new Error("Invalid session model");
      body={model:{id:model.id,providerID:model.providerID}};
    } else if (method==="POST" && approval) {
      const input=body as {decision?:unknown}|undefined;
      if (input?.decision !== "once" && input?.decision !== "reject") throw new Error("Invalid permission decision");
      body={decision:input.decision};
    } else if(method==="POST" && session?.[2]==="/prompt") {
      const input=body as {text?:unknown;delivery?:unknown;id?:unknown;resume?:unknown;files?:unknown}|undefined;
      if(typeof input?.text!=="string" || !input.text.trim() || Buffer.byteLength(input.text)>65536) throw new Error("Invalid prompt request");
      if (input.id !== undefined && (this.options.allowPrompt !== true || typeof input.id !== "string" || !/^msg_[a-zA-Z0-9_-]{1,128}$/.test(input.id))) throw new Error("Invalid message ID");
      if ((input.delivery !== undefined || input.resume !== undefined) && (input.delivery !== "steer" || !input.id || input.resume !== false)) {
        throw new Error("Invalid prompt delivery");
      }
      let files;
      if(input.files!==undefined){
        if(!managed || input.delivery || !Array.isArray(input.files) || input.files.length<1 || input.files.length>MAX_IMAGES) throw new Error("无效的 OpenCode 图片附件");
        let total=0;
        files=input.files.map(file=>{
          const image=imageDataUri(file?.uri);
          if(!image || typeof file?.name!=="string" || !/^[a-z0-9-]+\.(?:png|jpg)$/.test(file.name)) throw new Error("无效的 OpenCode 图片附件");
          total+=image.bytes;
          return {uri:file.uri,name:file.name};
        });
        if(total>MAX_TURN_IMAGE_BYTES) throw new Error("同一条消息的处理后图片不得超过 6 MiB");
      }
      body={text:input.text,...(input.id ? {id:input.id} : {}),...(input.delivery ? {delivery:input.delivery,resume:false} : {}),...(files ? {files} : {})};
    } else if(probeCompaction) {
      if(body!==undefined) throw new Error("Unexpected request body");
      body={};
    } else if(mcpAdmin) {
      if(method==="PUT"){
        const config=(body as {config?:unknown}|undefined)?.config;
        if(!isNativeMcpServerConfig(config)) throw new Error("Invalid MCP server config");
        body={config};
      } else if(method==="DELETE" || method==="POST"){
        if(body!==undefined) throw new Error("Unexpected request body");
      } else throw new Error("Route not allowed");
    } else if(body!==undefined) throw new Error("Unexpected request body");
    const headers={...this.headers(),"content-type":"application/json"};
    let response:Response;
    try {
      response=await fetch(this.origin+route,{method,headers,body:body===undefined?undefined:JSON.stringify(body),redirect:"error",signal:AbortSignal.timeout(method==="GET" ? 5000 : promptAllowed ? 30000 : 8000)});
    } catch(error) {
      const cause=(error as {cause?:{code?:unknown}})?.cause?.code;
      const code=typeof cause==="string"&&/^[A-Z_0-9]{1,35}$/.test(cause)?cause:undefined;
      throw new Error("OpenCode 本机请求失败"+(this.lastExit?`（进程退出 ${this.lastExit}）`:code?`（${code}）`:""));
    }
    if(!response.ok){await response.body?.cancel();throw new SidecarHttpError(response.status);}
    if (privateContext && response.body) {
      const reader = response.body.getReader();
      const chunks:Uint8Array[] = [];
      let size = 0;
      try {
        for (;;) {
          const {done,value} = await reader.read();
          if (done) break;
          size += value.byteLength;
          if (size > (this.options.maxContextBytes??2*1024*1024)) throw new Error("OpenCode context exceeds recovery size limit");
          chunks.push(value);
        }
      } finally { await reader.cancel().catch(()=>{}); reader.releaseLock(); }
      return JSON.parse(Buffer.concat(chunks).toString("utf8"));
    }
    if(method==="POST" && session?.[2]==="/prompt"){
      await response.body?.cancel();
      return;
    }
    return response.status===204?undefined:response.json();
  }
  async events(signal:AbortSignal):Promise<Response>{
    const response=await fetch(this.origin+"/api/event",{headers:this.headers(),redirect:"error",signal});
    if(!response.ok){await response.body?.cancel();throw new Error("Event HTTP "+response.status);}
    return response;
  }
  isRunning():boolean{ return !!this.child && !!this.origin && !!this.password && !this.stopping; }
  async stop():Promise<void>{
    if(this.cleanup)return this.cleanup;
    this.origin=undefined;this.password=undefined;this.localChat=false;this.fixtureTools=false;
    const child=this.child;
    const proof=this.hostProof;
    if(!child)return;
    this.stopping=true;
    const cleanup=async()=>{
      if(!this.hostClosed){
        child.stdin?.end();
        await new Promise<void>((resolve,reject)=>{
          const timer=setTimeout(()=>{child.removeListener("close",done);reject(new OwnedCleanupError(["OpenCode host timeout"],proof?[proof.file]:[]));},45000);
          function done(){clearTimeout(timer);resolve();}
          child.once("close",done);
          if(this.hostClosed){child.removeListener("close",done);done();}
        });
      }
      // No PID after a completed spawn error is the only no-process case.
      if(child.pid!==undefined){
        let receipt:unknown;
        try{receipt=proof&&JSON.parse(await readFile(proof.file,"utf8"));}catch{/* missing/invalid proof */}
        if(!proof||child.exitCode!==0||!confirmedHostExit(receipt,proof.token,child.pid,process.pid))
          throw new OwnedCleanupError(["OpenCode Job receipt"],proof?[proof.file]:[]);
      }
      this.child=undefined;
      this.hostProof=undefined;
    };
    this.cleanup=cleanup().finally(()=>{this.stopping=false;this.cleanup=undefined;});
    return this.cleanup;
  }
}

export class SidecarHttpError extends Error {
  constructor(readonly status: number) {
    super("Sidecar HTTP " + status);
  }
}

const stringRecord = (value: unknown, limit: number): boolean =>
  value === undefined || (!!value && typeof value === "object" && !Array.isArray(value) &&
    Object.entries(value as Record<string, unknown>).every(([key, item]) =>
      /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(key) && typeof item === "string" && !/[\r\n\0]/.test(item) && item.length <= limit));

const timeoutShape = (value: unknown): boolean =>
  value === undefined || (!!value && typeof value === "object" && !Array.isArray(value) &&
    Object.values(value as Record<string, unknown>).every((item) =>
      typeof item === "number" && Number.isInteger(item) && item > 0 && item <= 3_600_000));

/**
 * Defense in depth for the managed MCP registration route: only the exact native
 * shape this application builds is accepted, and Code Mode plus pooling stay off.
 */
export function isNativeMcpServerConfig(value: unknown): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const config = value as Record<string, unknown>;
  if (config.codemode !== false || config.pool !== false) return false;
  if (config.disabled !== undefined || config.protocol !== undefined) return false;
  if (!timeoutShape(config.timeout)) return false;
  if (config.type === "local") {
    const command = config.command;
    if (!Array.isArray(command) || command.length === 0 || command.length > 64) return false;
    if (!command.every((item) => typeof item === "string" && item.length > 0 && item.length <= 4096 && !item.includes("\0"))) return false;
    if (!stringRecord(config.environment, 8192)) return false;
    if (config.cwd !== undefined && (typeof config.cwd !== "string" || !path.isAbsolute(config.cwd) || config.cwd.includes("\0"))) return false;
    return true;
  }
  if (config.type === "remote") {
    if (typeof config.url !== "string" || config.url.length > 2048 || /[\s\0]/.test(config.url)) return false;
    let url: URL;
    try { url = new URL(config.url); } catch { return false; }
    if (url.username || url.password || url.hash) return false;
    if (!(url.protocol === "https:" || (url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)))) return false;
    if (config.oauth !== false) return false;
    return stringRecord(config.headers, 8192);
  }
  return false;
}
