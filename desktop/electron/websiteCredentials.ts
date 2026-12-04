import {randomUUID} from "node:crypto";
import {existsSync} from "node:fs";
import {readProtectedJSON,writeProtectedCipher} from "./vaultFile";
import type {Cookie} from "electron";

type CredentialType="password"|"token"|"app_password";
type ReusableSession={path:string;expiresAt:number;cookies:Pick<Cookie,"name"|"value"|"path"|"secure"|"httpOnly"|"sameSite"|"expirationDate">[]};
type Entry={
  id:string; revision:number; name:string; origin:string; kind:CredentialType;
  username:string; secret:string; createdAt:number; lastUsedAt?:number;
  reuseSession?:boolean; session?:ReusableSession;
};
type Protection={available:()=>boolean;encrypt:(value:string)=>Buffer;decrypt:(value:Buffer)=>string};

export function websiteOrigin(value:unknown,allowTestLoopback=false) {
  if(typeof value!=="string"||!value||value.length>512)throw new Error("请输入站点 Origin");
  const url=new URL(value);
  const fixtureHttp=allowTestLoopback&&url.protocol==="http:"&&["localhost","127.0.0.1","[::1]"].includes(url.hostname);
  if(url.protocol!=="https:"&&!fixtureHttp||url.username||url.password||url.search||url.hash||url.pathname!=="/")
    throw new Error("凭据必须绑定 HTTPS 站点 Origin，地址中不包含路径、参数或账号");
  return url.origin;
}

function publicEntry({username:_username,secret:_secret,session,...metadata}:Entry){return {...metadata,sessionAvailable:!!session&&session.expiresAt>Date.now()};}

export class WebsiteCredentialVault {
  constructor(private readonly file:string,private readonly protection:Protection,private readonly isolatedLoopback=false){}

  private read():Entry[]{
    if(!existsSync(this.file))return [];
    if(!this.protection.available())throw new Error("系统凭据保护不可用");
    const record=readProtectedJSON<{records:string}>(this.file,this.protection.decrypt,"flat");
    let entries:Entry[];
    try {entries=JSON.parse(record.records);}
    catch {throw new Error("网站凭据库格式无效，原文件已保留");}
    if(!Array.isArray(entries)||entries.length>128)throw new Error("网站凭据库格式无效，原文件已保留");
    return entries;
  }

  private write(entries:Entry[]){
    if(!this.protection.available())throw new Error("系统凭据保护不可用，无法保存网站凭据");
    writeProtectedCipher(this.file,this.protection.encrypt(JSON.stringify({records:JSON.stringify(entries)})).toString("base64"));
  }

  list(){return this.read().map(publicEntry);}
  containsSecret(text:string){
    return this.read().some(entry=>[entry.username,entry.secret,...(entry.session?.cookies.map(cookie=>cookie.value)??[])]
      .some(value=>value.length>=4&&text.includes(value)));
  }

  save(input:unknown){
    const value=input as Partial<Entry>|null;
    if(!value||typeof value.name!=="string"||!value.name.trim()||value.name.length>120||
       !["password","token","app_password"].includes(String(value.kind)))throw new Error("网站凭据名称或认证类型无效");
    const origin=websiteOrigin(value.origin,this.isolatedLoopback);
    const entries=this.read();
    const previous=entries.find(entry=>entry.id===value.id);
    if(value.id&&(!previous||value.revision!==previous.revision))throw new Error("凭据已更新，请刷新后重试");
    if(!previous&&entries.length>=128)throw new Error("最多保存 128 条网站凭据");
    const username=value.username===undefined?previous?.username??"":value.username;
    const secret=value.secret===undefined?previous?.secret:value.secret;
    if(typeof username!=="string"||username.length>512||/[\r\n\0]/.test(username)||
       typeof secret!=="string"||!secret||secret.length>8192||/[\r\n\0]/.test(secret)||
       (value.kind!=="token"&&!username))throw new Error("请输入有效的认证信息");
    if(previous&&previous.origin!==origin&&value.secret===undefined)
      throw new Error("目标站点改变后请重新输入凭据");
    if(value.reuseSession!==undefined&&typeof value.reuseSession!=="boolean")throw new Error("无效的登录会话设置");
    const saved:Entry={id:previous?.id??randomUUID(),revision:(previous?.revision??0)+1,name:value.name.trim(), origin,
      kind:value.kind as CredentialType,username,secret,createdAt:previous?.createdAt??Date.now(),lastUsedAt:previous?.lastUsedAt,
      reuseSession:value.kind!=="token"&&(value.reuseSession??previous?.reuseSession??false)};
    this.write([...entries.filter(item=>item!==previous),saved]);
    return publicEntry(saved);
  }

  remove(id:unknown,revision:unknown){
    const entries=this.read();
    const selected=entries.find(item=>item.id===id);
    if(!selected||selected.revision!==revision)throw new Error("凭据已更新，请刷新后重试");
    this.write(entries.filter(item=>item!==selected));
  }

  readSession(id:string,revision:number,origin:string){
    const entry=this.read().find(item=>item.id===id&&item.revision===revision&&item.origin===origin);
    if(!entry)throw new Error("站点凭据已更新或撤销");
    return entry.reuseSession&&entry.session&&entry.session.expiresAt>Date.now()?entry.session:undefined;
  }

  clearSession(id:unknown,revision:unknown){
    const entries=this.read();
    const entry=entries.find(item=>item.id===id&&item.revision===revision);
    if(!entry)throw new Error("凭据已更新或撤销");
    if(entry.session){delete entry.session;this.write(entries);}
  }

  saveSession(id:string,revision:number,address:string,cookies:Cookie[]){
    const url=new URL(address);
    const entries=this.read();
    const entry=entries.find(item=>item.id===id&&item.revision===revision&&item.origin===url.origin);
    if(!entry?.reuseSession||url.search||url.hash||!/^[a-zA-Z0-9/_.-]{1,512}$/.test(url.pathname))return;
    const approved=cookies.filter(cookie=>cookie.domain?.replace(/^\./,"")===url.hostname&&cookie.hostOnly&&
      (cookie.secure||this.isolatedLoopback&&url.protocol==="http:")&&cookie.value.length<=8192&&
      /^\/(?!\/)[^\r\n]*$/.test(cookie.path??"/")&&(cookie.expirationDate===undefined||cookie.expirationDate>Date.now()/1000));
    if(!approved.length||approved.length>32)return;
    entry.session={path:url.pathname,expiresAt:Date.now()+24*3_600_000,cookies:approved.map(
      ({name,value,path,secure,httpOnly,sameSite,expirationDate})=>({name,value,path,secure,httpOnly,sameSite,expirationDate}))};
    this.write(entries);
  }

  async authenticate<T>(id:string,revision:number,currentOrigin:string,consumer:(value:Pick<Entry,"username"|"secret"|"kind">)=>Promise<T>){
    const origin=websiteOrigin(currentOrigin,this.isolatedLoopback);
    const entry=this.read().find(value=>value.id===id&&value.revision===revision&&value.origin===origin);
    if(!entry)throw new Error("凭据已撤销、已更新或当前站点未经授权");
    try {
      return await consumer({username:entry.username,secret:entry.secret,kind:entry.kind});
    }finally {
      const latest=this.read(),current=latest.find(value=>value.id===entry.id&&value.revision===entry.revision);
      if(current){current.lastUsedAt=Date.now();this.write(latest);}
    }
  }
}
