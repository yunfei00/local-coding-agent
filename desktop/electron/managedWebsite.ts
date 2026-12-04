import {BrowserWindow,session,type DownloadItem,type Session,type WebContents} from "electron";
import {randomUUID} from "node:crypto";
import {setTimeout as wait} from "node:timers/promises";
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
};
export type ConfigureWebsite=(origin:string,storage:Session,contents:WebContents)=>Promise<void>;

/** Chromium runs the website in an isolated, non-persistent session. */
export class ManagedWebsite {
  private readonly browser:BrowserWindow;
  private readonly storage:Session;
  private readonly redactions=new Set<string>();
  private authorizeDownload?: (item:DownloadItem)=>boolean;
  private closed=false;
  constructor(readonly origin:string,visible:boolean,private readonly signal:AbortSignal,allowTestLoopback=false,
    private readonly configure?:ConfigureWebsite){
    websiteOrigin(origin,allowTestLoopback);
    signal.throwIfAborted();
    this.storage=session.fromPartition("lca-website-"+randomUUID(),{cache:false});
    this.storage.setPermissionRequestHandler((_contents,_permission,reply)=>reply(false));
    this.storage.setPermissionCheckHandler(()=>false);
    this.storage.webRequest.onBeforeRequest((request,reply)=>{
      let allowed=false;
      try{checkedURL(request.url,this.origin);allowed=true;}catch{/* Block external origins before dispatch. */}
      reply({cancel:!allowed});
    });
    this.browser=new BrowserWindow({show:visible,width:1024,height:720,title:"受管网站",
      webPreferences:{session:this.storage,nodeIntegration:false,contextIsolation:true,sandbox:true,
        webSecurity:true,devTools:false}});
    this.browser.webContents.setWindowOpenHandler(()=>({action:"deny"}));
    this.browser.webContents.on("will-attach-webview",event=>event.preventDefault());
    this.browser.webContents.on("will-navigate",(event,url)=>{
      try{checkedURL(url,this.origin);}catch{event.preventDefault();}
    });
    this.browser.webContents.on("will-redirect",(event,url)=>{
      try{checkedURL(url,this.origin);}catch{event.preventDefault();}
    });
    this.storage.on("will-download",(event,item,contents)=>{
      if(contents!==this.browser.webContents||!this.authorizeDownload?.(item))event.preventDefault();
    });
    signal.addEventListener("abort",this.closeWindow,{once:true});
  }

  private closeWindow=()=>{
    if(!this.closed){this.closed=true;if(!this.browser.isDestroyed())this.browser.destroy();}
  };

  async close(){
    this.signal.removeEventListener("abort",this.closeWindow);
    this.closeWindow();
    this.redactions.clear();
    await this.storage.clearStorageData();
  }

  async open(url:string){
    this.signal.throwIfAborted();
    if(this.configure)await this.configure(this.origin,this.storage,this.browser.webContents);
    else await this.storage.setProxy({mode:"direct"});
    this.signal.throwIfAborted();
    await this.browser.loadURL(checkedURL(url,this.origin));
    this.currentOrigin();
  }

  private currentOrigin(){
    this.signal.throwIfAborted();
    if(this.browser.isDestroyed())throw new Error("受管浏览器已关闭");
    return new URL(checkedURL(this.browser.webContents.getURL(),this.origin)).origin;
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

  async download(css:string,temporaryFile:string){
    const address=await this.element(css,(query,origin)=>{
      if(location.origin!==origin)return "";
      const link=document.querySelector(query);
      return link instanceof HTMLAnchorElement ? link.href : "";
    });
    if(!address||this.authorizeDownload)throw new Error("下载链接无效或已有下载进行中");
    const expected=checkedURL(address,this.origin);
    let item:DownloadItem|undefined,timer:ReturnType<typeof setTimeout>|undefined;
    const limit=16*1024*1024;
    let cancelled=()=>{};
    try{
      return await new Promise<void>((resolve,reject)=>{
        cancelled=()=>{item?.cancel();reject(new Error("下载已取消"));};
        this.signal.addEventListener("abort",cancelled,{once:true});
        if(this.signal.aborted){cancelled();return;}
        timer=setTimeout(()=>{item?.cancel();reject(new Error("网站下载超时"));},45000);
        this.authorizeDownload=candidate=>{
          const urls=candidate.getURLChain();
          if(item||urls[0]!==expected||candidate.getTotalBytes()>limit)return false;
          try{for(const url of urls)checkedURL(url,this.origin);}catch{return false;}
          item=candidate;
          candidate.setSavePath(temporaryFile);
          candidate.on("updated",()=>{if(candidate.getReceivedBytes()>limit)candidate.cancel();});
          candidate.once("done",(_event,state)=>{
            if(state==="completed"&&candidate.getReceivedBytes()>0&&candidate.getReceivedBytes()<=limit)resolve();
            else reject(new Error("网站下载未完成或超过大小限制"));
          });
          return true;
        };
        void this.element(css,(query,origin)=>{
          const link=document.querySelector(query);
          if(location.origin!==origin||!(link instanceof HTMLAnchorElement))return false;
          link.click();return true;
        }).then(clicked=>{if(!clicked)reject(new Error("未找到授权的下载链接"));},reject);
      });
    }finally{
      clearTimeout(timer);
      this.signal.removeEventListener("abort",cancelled);
      this.authorizeDownload=undefined;
    }
  }

  async login(vault:WebsiteCredentialVault,id:string,revision:number,form:LoginForm){
    const username=selector(form.username),password=selector(form.password),submit=selector(form.submit),success=selector(form.success);
    await this.open(form.page);
    await vault.authenticate(id,revision,this.currentOrigin(),async entry=>{
      if(entry.kind==="token")throw new Error("该登录步骤需要密码凭据");
      this.redactions.add(entry.username);
      this.redactions.add(entry.secret);
      const fields={username,password,submit,user:entry.username,secret:entry.secret,origin:this.currentOrigin()};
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
    const deadline=Date.now()+12000;
    while(Date.now()<deadline){
      if(!this.browser.webContents.isLoading()&&await this.element(success,(query,origin)=>
        location.origin===origin&&document.querySelector(query)!==null))return;
      await wait(150,undefined,{signal:this.signal});
    }
    throw new Error("登录尚未确认，可能需要验证码、多因素认证或人工检查");
  }
}
