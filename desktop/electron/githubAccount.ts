import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {existsSync} from "node:fs";
import path from "node:path";
import {randomUUID} from "node:crypto";

export type GitHubIdentity={login:string;mode:"cli"|"oauth"};
export type GitHubSecret=GitHubIdentity&{token:string;client:string};
type Store={read:()=>GitHubSecret|undefined;save:(value?:GitHubSecret)=>void};
type Device={key:string;client:string;device:string;interval:number;expires:number;next:number};
type Cli=(login?:string)=>Promise<unknown>;
type RecordValue=Record<string,unknown>;
export function object(input:unknown):RecordValue{
  if(!input||typeof input!=="object"||Array.isArray(input))throw new Error("GitHub 返回格式无效");
  return input as RecordValue;
}
export const repository=/^[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9_.-]{1,100}$/i;
export function validateRepo(value:string){
  if(typeof value!=="string"||!repository.test(value)||/\/\.{1,2}$/.test(value))throw new Error("请输入 GitHub 仓库，格式为 owner/repo");
  return value;
}
function loginName(data:unknown){
  const {login}=object(data);
  if(typeof login!=="string"||!/^[a-z0-9][a-z0-9-]{0,38}$/i.test(login))throw new Error("GitHub 账号无效");
  return login;
}
export class GitHubTransportError extends Error {}
export async function githubFetch(request:typeof fetch,url:string,init:RequestInit,limit:number,canRetry=true){
  const host=new URL(url).hostname;
  const send=async(retry:boolean):Promise<Response>=>{
    try{return await request(url,{...init,redirect:"error",signal:AbortSignal.timeout(25000)});}
    catch(error){
      const text=error instanceof Error?error.message:"";
      const reason=/TLS|证书/.test(text)?"证书校验失败":/407/.test(text)?"代理认证失败":
        /DNS/.test(text)?"域名解析失败":/超时|Timeout/.test(text)?"连接超时":"连接失败";
      if(retry&&!/TLS|证书|407|重定向/.test(text)){
        await new Promise(resolve=>setTimeout(resolve,500));
        return send(false);
      }
      const message=host+" "+reason+"，请检查网络与「GitHub 技能、市场与授权」代理设置";
      if(/TLS|证书|407|重定向/.test(text))throw new Error(message);
      throw new GitHubTransportError(message);
    }
  };
  const response=await send(canRetry&&!init.method&&!new Headers(init.headers).has("Authorization"));
  if(!response.ok||!response.body){
    await response.body?.cancel().catch(()=>{});
    const reason=response.status===401?"授权无效或已过期，请重新连接":response.status===404?"未找到公开仓库或对应文件":
      [403,429].includes(response.status)?"访问受限或已达到请求上限，请稍后重试":"服务暂不可用";
    throw new Error("GitHub HTTP "+response.status+" · "+reason);
  }
  const stream=response.body.getReader(),chunks:Buffer[]=[];
  let total=0;
  try{
    for(;;){
      const {done,value}=await stream.read();
      if(done)break;
      total+=value.length;
      if(total>limit)throw new Error();
      chunks.push(Buffer.from(value));
    }
    return Buffer.concat(chunks);
  }catch{throw new Error("GitHub 响应中断或超过大小限制");}
  finally{await stream.cancel().catch(()=>{});}
}
export function decodeGitHub(data:Buffer):unknown{
  try{return JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(data));}
  catch{throw new Error("GitHub 未返回有效的 JSON");}
}

// Use only the installed CLI and two read-only routes. Never run auth token,
// inherit a project directory, pass a credential to the renderer, or run shell code.
export function installedCli(){
  return (process.platform==="win32"?[path.join(process.env.ProgramFiles||"C:\\Program Files","GitHub CLI","gh.exe")]:
    ["/usr/bin/gh","/usr/local/bin/gh","/opt/homebrew/bin/gh"]).find(p=>path.isAbsolute(p)&&existsSync(p));
}
export async function readCli(login?:string){
  const file=installedCli();
  if(!file)throw new Error("未检测到系统安装的 GitHub CLI");
  const route=login?"users/"+loginName({login})+"/repos?type=owner&sort=updated&per_page=50":"user";
  const env={...process.env,GH_PROMPT_DISABLED:"1",GH_NO_UPDATE_NOTIFIER:"1"};
  for(const key of Object.keys(env))if(/^(GH_TOKEN|GITHUB_TOKEN|GH_HOST|GH_DEBUG|GH_CONFIG_DIR|GH_ENTERPRISE_TOKEN|GITHUB_ENTERPRISE_TOKEN)$/i.test(key))delete (env as NodeJS.ProcessEnv)[key];
  try{
    const {stdout}=await promisify(execFile)(file,["api","--hostname","github.com","--method","GET",route],
      {cwd:path.dirname(file),windowsHide:true,timeout:20000,maxBuffer:2*1024*1024,encoding:"utf8",env});
    return JSON.parse(stdout) as unknown;
  }catch{throw new Error("GitHub CLI 尚未登录或连接失败，请先确认 gh auth status。");}
}

export class GitHubAccount {
  private device?:Device;
  private epoch=0;
  private polling=false;
  constructor(private request:typeof fetch,private store:Store,private cli:Cli=readCli,private now=Date.now){}
  status():GitHubIdentity|undefined{
    const value=this.store.read();
    if(value)return {login:value.login,mode:value.mode};
  }
  cancel(key?:string){
    if(key&&key!==this.device?.key)return;
    this.epoch++;this.device=undefined;
  }
  disconnect(){this.cancel();this.store.save(undefined);}
  async connectCli(){
    this.cancel();const epoch=this.epoch;
    const login=loginName(await this.cli());
    if(epoch!==this.epoch)throw new Error("连接已取消");
    this.store.save({login,mode:"cli",token:"",client:""});
    return this.status();
  }
  private async post(route:string,body:Record<string,string>){
    return object(decodeGitHub(await githubFetch(this.request,"https://github.com/login/"+route,
      {method:"POST",headers:{Accept:"application/json","Content-Type":"application/x-www-form-urlencoded"},
        body:new URLSearchParams(body).toString()},16384)));
  }
  async begin(client:string){
    // Only the public OAuth App ID belongs in the desktop client.
    if(typeof client!=="string"||!(/^(?:Ov23li[A-Za-z0-9]{14}|[a-f0-9]{20})$/.test(client)))
      throw new Error("需要 GitHub OAuth App 的公开 Client ID，请勿填写密钥或令牌");
    this.cancel();const epoch=this.epoch;
    const data=await this.post("device/code",{client_id:client});
    if(epoch!==this.epoch)throw new Error("连接已取消");
    if(data.verification_uri!=="https://github.com/login/device"||typeof data.device_code!=="string"||!data.device_code||
        typeof data.user_code!=="string"||!/^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(data.user_code)||
        !Number.isInteger(data.expires_in)||Number(data.expires_in)<=0||
        !Number.isInteger(data.interval)||Number(data.interval)<1||Number(data.interval)>900)
      throw new Error("无法获取设备码，请确认 Client ID 并在 GitHub 开启 Device Flow");
    const key=randomUUID(),interval=Number(data.interval)*1000,expires=this.now()+Math.min(900,Number(data.expires_in))*1000;
    this.device={key,client,device:data.device_code,interval,expires,next:this.now()+interval};
    return {code:data.user_code,key,expires};
  }
  async poll(key:string){
    const d=this.device;
    if(!d||d.key!==key)throw new Error("授权已取消");
    if(this.now()>=d.expires){this.cancel();throw new Error("设备码已过期，请重新连接");}
    if(this.polling||this.now()<d.next)return null;
    this.polling=true;
    try{
      const result=await this.post("oauth/access_token",{client_id:d.client,device_code:d.device,grant_type:"urn:ietf:params:oauth:grant-type:device_code"});
      if(d!==this.device)throw new Error("授权已取消");
      if(result.error==="slow_down")d.interval=Math.max(d.interval+5000,Number.isInteger(result.interval)?Number(result.interval)*1000:0);
      if(result.error==="authorization_pending"||result.error==="slow_down"){d.next=this.now()+d.interval;return null;}
      if(result.error==="access_denied")throw new Error("你已拒绝 GitHub 授权");
      if(result.error==="expired_token")throw new Error("设备码已过期，请重新连接");
      if(typeof result.access_token!=="string"||!result.access_token||String(result.token_type).toLowerCase()!=="bearer"||result.scope!=="")
        throw new Error("未获得仅公开信息的授权。请在 GitHub 撤销此应用的旧授权后重试。");
      const login=loginName(await this.api("user",result.access_token));
      if(d!==this.device||this.now()>=d.expires)throw new Error("授权已取消或已过期");
      this.store.save({login,mode:"oauth",token:result.access_token,client:d.client});
      this.device=undefined;
      return this.status();
    }catch(error){this.cancel(key);throw error;}
    finally{this.polling=false;}
  }
  private async api(route:string,token:string){
    return decodeGitHub(await githubFetch(this.request,"https://api.github.com/"+route,
      {headers:{Accept:"application/vnd.github+json",...(token?{Authorization:"Bearer "+token}:{})}},2*1024*1024));
  }
  async repositories(){
    const account=this.store.read();
    if(!account)throw new Error("请先连接 GitHub");
    const login=loginName(account);
    if(account.mode==="cli"&&loginName(await this.cli())!==login)throw new Error("GitHub CLI 账号已变更，请断开后重新连接");
    const result=account.mode==="cli"?await this.cli(login):await this.api("users/"+login+"/repos?type=owner&sort=updated&per_page=50",account.token);
    if(!Array.isArray(result))throw new Error("无法读取公开仓库列表");
    return result.map(object).filter(r=>r.private===false&&typeof r.full_name==="string"&&r.full_name.startsWith(login+"/"))
      .map(r=>validateRepo(String(r.full_name))).slice(0,50);
  }
  // Keep any OAuth headers strictly on GitHub API routes.
  async publicBlob(repo:string,sha:string,limit:number){
    if(!/^[0-9a-f]{40}$/.test(sha))throw new Error("GitHub 文件编号无效");
    const account=this.store.read();
    const token=account?.mode==="oauth"?account.token:"";
    const url="https://api.github.com/repos/"+validateRepo(repo)+"/git/blobs/"+sha;
    return githubFetch(this.request,url,{headers:{Accept:"application/vnd.github.raw+json",
      ...(token?{Authorization:"Bearer "+token}:{})}},limit);
  }
  async metadata(repo:string,tree?:string){
    const account=this.store.read();
    if(tree&&!/^[0-9a-f]{40}$/.test(tree))throw new Error("提交编号无效");
    const url="https://api.github.com/repos/"+validateRepo(repo)+(tree?"/git/trees/"+tree+"?recursive=1":"/commits/HEAD");
    const token=account?.mode==="oauth"?account.token:"";
    return githubFetch(this.request,url,{headers:{Accept:tree?"application/vnd.github+json":"application/vnd.github.sha",
      ...(token?{Authorization:"Bearer "+token}:{})}},8*1024*1024);
  }
}
