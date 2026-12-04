import {BrowserWindow,session,type DownloadItem,type Session,type WebContents} from "electron";
import {randomUUID} from "node:crypto";
import {setTimeout as wait} from "node:timers/promises";
import {statfs} from "node:fs/promises";
import path from "node:path";
import {websiteOrigin,type WebsiteCredentialVault} from "./websiteCredentials";

function checkedURL(value:string,origin:string){
  const url=new URL(value,origin);
  if(url.origin!==origin||url.username||url.password||url.protocol!==new URL(origin).protocol)
    throw new Error("网页访问超出已授权站点");
  return url.href;
}

function selector(value:unknown){
  if(typeof value!=="string"||!value.trim()||value.length>512||/[\u0000-\u001f]/.test(value))
    throw new Error("无效网页元素定位");
  return value;
}

export type LoginForm={
  page:string;username:string;password:string;submit:string;success:string;
  pageSeconds?:number;confirmationSeconds?:number;
  authOrigin?:string;redirectOrigins?:string[];
};
export function loginTimeout(value:unknown){
  if(value===undefined)return 60;
  if(typeof value!=="number"||!Number.isInteger(value)||value<1||value>300)
    throw new Error("页面及登录等待时间必须在 1 到 300 秒之间");
  return value;
}
export type ConfigureWebsite=(origin:string,storage:Session,contents:WebContents)=>Promise<void>;

/** Chromium runs the website in an isolated, non-persistent session. */
export class ManagedWebsite {
  private readonly browser:BrowserWindow;
  private readonly storage:Session;
  private readonly redactions=new Set<string>();
  private authorizeDownload?: (item:DownloadItem)=>boolean;
  private configured=false;
  private closed=false;
  private loginOrigins?:ReadonlySet<string>;
  private authenticationOrigin?:string;
  constructor(readonly origin:string,visible:boolean,private readonly signal:AbortSignal,allowTestLoopback=false,
    private readonly configure?:ConfigureWebsite){
    websiteOrigin(origin,allowTestLoopback);
    signal.throwIfAborted();
    this.storage=session.fromPartition("lca-website-"+randomUUID(),{cache:false});
    this.storage.setPermissionRequestHandler((_contents,_permission,reply)=>reply(false));
    this.storage.setPermissionCheckHandler(()=>false);
    this.storage.webRequest.onBeforeRequest((request,reply)=>{
      let allowed=false;
      try{
        const address=new URL(this.allowedURL(request.url));
        allowed=!this.loginOrigins||["GET","HEAD","OPTIONS"].includes(request.method)||
          address.origin===this.authenticationOrigin;
      }catch{/* Block external origins before dispatch. */}
      reply({cancel:!allowed});
    });
    this.browser=new BrowserWindow({show:visible,width:1024,height:720,title:"受管网站",
      webPreferences:{session:this.storage,nodeIntegration:false,contextIsolation:true,sandbox:true,
        webSecurity:true,devTools:false}});
    this.browser.webContents.setWindowOpenHandler(()=>({action:"deny"}));
    this.browser.webContents.on("will-attach-webview",event=>event.preventDefault());
    this.browser.webContents.on("will-navigate",(event,url)=>{
      try{this.allowedURL(url);}catch{event.preventDefault();}
    });
    this.browser.webContents.on("will-redirect",(event,url)=>{
      try{this.allowedURL(url);}catch{event.preventDefault();}
    });
    this.storage.on("will-download",(event,item,contents)=>{
      if(contents!==this.browser.webContents||!this.authorizeDownload?.(item))event.preventDefault();
    });
    signal.addEventListener("abort",this.closeWindow,{once:true});
  }

  private closeWindow=()=>{
    if(!this.closed){this.closed=true;if(!this.browser.isDestroyed())this.browser.destroy();}
  };

  private allowedURL(value:string){
    const target=new URL(value,this.origin);
    if(target.origin!==this.origin&&!this.loginOrigins?.has(target.origin))throw new Error("网页访问超出已授权站点");
    return checkedURL(target.href,target.origin);
  }

  async close(){
    this.signal.removeEventListener("abort",this.closeWindow);
    this.closeWindow();
    this.redactions.clear();
    await this.storage.clearStorageData();
  }

  async open(url:string,timeoutSeconds=60){
    this.signal.throwIfAborted();
    if(!this.configured){
      if(this.configure)await this.configure(this.origin,this.storage,this.browser.webContents);
      else await this.storage.setProxy({mode:"direct"});
      this.configured=true;
    }
    this.signal.throwIfAborted();
    let timer:ReturnType<typeof setTimeout>|undefined;
    try{
      await Promise.race([this.browser.loadURL(this.allowedURL(url)),new Promise<never>((_,reject)=>{
        timer=setTimeout(()=>{
          reject(new Error("加载授权页面超时"));
          if(!this.browser.isDestroyed())this.browser.webContents.stop();
        },timeoutSeconds*1000);
      })]);
    }finally{clearTimeout(timer);}
    this.currentOrigin();
  }

  private currentOrigin(){
    this.signal.throwIfAborted();
    if(this.browser.isDestroyed())throw new Error("受管浏览器已关闭");
    return new URL(this.allowedURL(this.browser.webContents.getURL())).origin;
  }

  private async element<T>(css:string,body:(selector:string,origin:string)=>T):Promise<T>{
    const where=selector(css),origin=this.currentOrigin();
    const result=await this.browser.webContents.executeJavaScriptInIsolatedWorld(1001,[
      {code:"("+body.toString()+")("+JSON.stringify(where)+","+JSON.stringify(origin)+")"},
    ]);
    this.currentOrigin();
    return result as T;
  }

  async text(css:string){
    const text=await this.element(css,(query,origin)=>{
      if(location.origin!==origin)return "";
      const target=document.querySelector(query);
      return target instanceof HTMLElement&&!(target instanceof HTMLInputElement)&&!(target instanceof HTMLTextAreaElement)
        ? target.innerText.slice(0,16000):"";
    });
    return [...this.redactions].reduce((current,secret)=>current.split(secret).join("[已脱敏]"),text);
  }

  async download(css:string,temporaryFile:string,options:{idleMs?:number;progress?:(bytes:number,total:number)=>void}={}){
    const address=await this.element(css,(query,origin)=>{
      if(location.origin!==origin)return "";
      const link=document.querySelector(query);
      if(link instanceof HTMLAnchorElement)return link.href;
      return link instanceof HTMLButtonElement?link.dataset.downloadUrl??"":"";
    });
    if(!address||this.authorizeDownload)throw new Error("下载链接无效或已有下载进行中");
    const expected=checkedURL(address,this.origin);
    let item:DownloadItem|undefined,timer:ReturnType<typeof setTimeout>|undefined;
    const directory=path.dirname(temporaryFile);
    const disk=await statfs(directory);
    const reserve=64*1024*1024;
    const free=disk.bavail*disk.bsize;
    if(free<=reserve)throw new Error("下载目录磁盘空间不足");
    let received=0,checkedBytes=0,retries=0;
    let retryTimer:ReturnType<typeof setTimeout>|undefined;
    let cancelled=()=>{};
    try{
      return await new Promise<void>((resolve,reject)=>{
        cancelled=()=>{item?.cancel();reject(new Error("下载已取消"));};
        this.signal.addEventListener("abort",cancelled,{once:true});
        if(this.signal.aborted){cancelled();return;}
        const fail=(message:string)=>{reject(new Error(message));item?.cancel();};
        const heartbeat=()=>{
          clearTimeout(timer);
          timer=setTimeout(()=>fail("网站下载长时间没有进度"),options.idleMs??120_000);
        };
        heartbeat();
        this.authorizeDownload=candidate=>{
          const urls=candidate.getURLChain();
          if(item||urls[0]!==expected)return false;
          try{for(const url of urls)checkedURL(url,this.origin);}catch{return false;}
          item=candidate;
          if(candidate.getTotalBytes()>free-reserve){fail("下载目录没有足够空间存放文件");return false;}
          candidate.setSavePath(temporaryFile);
          candidate.on("updated",(_event,state)=>{
            const bytes=candidate.getReceivedBytes(),total=candidate.getTotalBytes();
            if(bytes>received){received=bytes;heartbeat();options.progress?.(bytes,total);}
            if(bytes-checkedBytes>=16*1024*1024){
              checkedBytes=bytes;
              void statfs(directory).then(current=>{
                if(this.authorizeDownload&&current.bavail*current.bsize<reserve)fail("下载期间磁盘剩余空间不足");
              },()=>{if(this.authorizeDownload)fail("无法检查下载目录磁盘空间");});
            }
            if(state==="interrupted"&&!retryTimer){
              if(retries>=2||!candidate.canResume()||(!candidate.getETag()&&!candidate.getLastModifiedTime())){
                fail("下载已中断，服务器未提供可确认的续传信息或已达到重试上限");return;
              }
              retryTimer=setTimeout(()=>{retryTimer=undefined;if(!this.signal.aborted)candidate.resume();},1000*++retries);
            }
          });
          candidate.once("done",(_event,state)=>{
            if(state==="completed"&&candidate.getReceivedBytes()>0)resolve();
            else reject(new Error("网站下载未完成"));
          });
          return true;
        };
        void this.element(css,(query,origin)=>{
          const link=document.querySelector(query);
          if(location.origin!==origin||!(link instanceof HTMLAnchorElement||link instanceof HTMLButtonElement))return false;
          link.click();return true;
        }).then(clicked=>{if(!clicked)reject(new Error("未找到授权的下载链接"));},reject);
      });
    }finally{
      clearTimeout(timer);
      clearTimeout(retryTimer);
      this.signal.removeEventListener("abort",cancelled);
      this.authorizeDownload=undefined;
    }
  }

  async login(vault:WebsiteCredentialVault,id:string,revision:number,form:LoginForm){
    if(this.loginOrigins)throw new Error("已有登录步骤正在运行");
    const authenticationOrigin=form.authOrigin??this.origin;
    this.loginOrigins=new Set([this.origin,authenticationOrigin,...(form.redirectOrigins??[])]);
    this.authenticationOrigin=authenticationOrigin;
    try{await this.loginWithinScope(vault,id,revision,form,authenticationOrigin);}
    finally{this.loginOrigins=undefined;this.authenticationOrigin=undefined;}
  }

  private async loginWithinScope(vault:WebsiteCredentialVault,id:string,revision:number,form:LoginForm,authenticationOrigin:string){
    const username=selector(form.username),password=selector(form.password),submit=selector(form.submit),success=selector(form.success);
    const successful=async()=>this.currentOrigin()===this.origin&&
      this.element(success,(query,origin)=>location.origin===origin&&document.querySelector(query)!==null);
    const pageSeconds=loginTimeout(form.pageSeconds),confirmationSeconds=loginTimeout(form.confirmationSeconds);
    const session=authenticationOrigin===this.origin?vault.readSession(id,revision,this.origin):undefined;
    if(session){
      try{
        for(const cookie of session.cookies){
          const url=checkedURL(cookie.path??"/",this.origin);
          await this.storage.cookies.set({...cookie,url});
        }
        await this.open(session.path,pageSeconds);
        if(await successful())return;
      }catch{this.signal.throwIfAborted();}
      await this.storage.clearStorageData({storages:["cookies"]});
      vault.clearSession(id,revision);
    }
    await this.open(form.page,pageSeconds);
    if(this.currentOrigin()!==authenticationOrigin)throw new Error("登录页未到达已授权的认证站点");
    await vault.authenticate(id,revision,authenticationOrigin,async entry=>{
      if(entry.kind==="token")throw new Error("该登录步骤需要密码凭据");
      this.redactions.add(entry.username);
      this.redactions.add(entry.secret);
      const fields={username,password,submit,user:entry.username,secret:entry.secret,origin:authenticationOrigin};
      const fill=(value:typeof fields)=>{
        const user=document.querySelector(value.username);
        const pass=document.querySelector(value.password);
        const button=document.querySelector(value.submit);
        if(location.origin!==value.origin||!(user instanceof HTMLInputElement)||!(pass instanceof HTMLInputElement)||
           pass.type!=="password"||!(button instanceof HTMLElement)||!pass.form||
           user.form!==pass.form||!pass.form.contains(button))return false;
        const overridden=button.getAttribute("formaction");
        const destination=new URL(overridden||pass.form.action||location.href,location.href);
        const method=(button.getAttribute("formmethod")||pass.form.method).toLowerCase();
        if(destination.origin!==value.origin||method!=="post")return false;
        const set=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value")!.set!;
        set.call(user,value.user);set.call(pass,value.secret);
        for(const control of [user,pass])control.dispatchEvent(new Event("input",{bubbles:true}));
        button.click();
        return true;
      };
      const accepted=await this.browser.webContents.executeJavaScriptInIsolatedWorld(1001,[
        {code:"("+fill.toString()+")("+JSON.stringify(fields)+")"},
      ]);
      if(!accepted)throw new Error("未找到同源 POST 登录表单，请检查授权及定位");
    });
    const deadline=Date.now()+confirmationSeconds*1000;
    while(Date.now()<deadline){
      if(!this.browser.webContents.isLoading()&&await successful()){
        if(authenticationOrigin===this.origin){
          const url=checkedURL(this.browser.webContents.getURL(),this.origin);
          vault.saveSession(id,revision,url,await this.storage.cookies.get({url}));
        }
        return;
      }
      await wait(150,undefined,{signal:this.signal});
    }
    throw new Error("登录尚未确认，可能需要验证码、多因素认证或人工检查");
  }
}
