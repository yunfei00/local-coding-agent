import path from "node:path";
import {createHash,randomUUID} from "node:crypto";
import {link,lstat,mkdtemp,open,realpath,rm,writeFile} from "node:fs/promises";
import {ManagedWebsite,type ConfigureWebsite,type LoginForm} from "./managedWebsite";
import {websiteOrigin,type WebsiteCredentialVault} from "./websiteCredentials";
import {isScopedResource} from "./openCodePermissions";

export type WebsiteWorkflow={
  schema_version:1;origin:string;login:LoginForm;
  version:string;checksum:string;download:string;
};
export type WebsiteCheckpoint={
  version:string;sha256:string;phase:"downloading"|"downloaded"|"reported";
};
const sha=/^[a-f0-9]{64}$/;
const maxArtifact=16*1024*1024;

export function parseWebsiteWorkflow(value:unknown,allowTestLoopback=false):WebsiteWorkflow{
  const raw=value as Partial<WebsiteWorkflow>|null;
  if(!raw||raw.schema_version!==1||Object.keys(raw).length!==6||!raw.login||
    Object.keys(raw.login).length!==5)throw new Error("网站工作流格式无效");
  const origin=websiteOrigin(raw.origin,allowTestLoopback);
  const {page,username,password,submit,success}=raw.login;
  const fields=[username,password,submit,success,raw.version,raw.checksum,raw.download];
  if(typeof page!=="string"||!page.startsWith("/")||page.startsWith("//")||/[?#\\\r\n]/.test(page)||
    page.length>512||new URL(page,origin).origin!==origin||
    fields.some(item=>typeof item!=="string"||!item.trim()||item.length>512||/[\u0000-\u001f]/.test(item)))
    throw new Error("网站工作流的路径或元素定位无效");
  return {schema_version:1,origin,login:{page,username,password,submit,success},
    version:raw.version!,checksum:raw.checksum!,download:raw.download!};
}

export function websiteWorkflowDigest(value:WebsiteWorkflow){
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

async function verifyArtifact(file:string,digest:string){
  const info=await lstat(file);
  if(info.isSymbolicLink()||!info.isFile()||info.size<1||info.size>maxArtifact||await realpath(file)!==file)
    throw new Error("工作流文件不可用或不在授权目录");
  const handle=await open(file,"r");
  try{
    const opened=await handle.stat();
    if(!opened.isFile()||opened.dev!==info.dev||opened.ino!==info.ino||opened.size!==info.size)
      throw new Error("工作流文件在校验前发生变化");
    const buffer=Buffer.alloc(info.size+1);
    let length=0;
    while(length<buffer.length){
      const {bytesRead}=await handle.read(buffer,length,buffer.length-length,length);
      if(!bytesRead)break;
      length+=bytesRead;
    }
    const bytes=buffer.subarray(0,length);
    if(length!==info.size||createHash("sha256").update(bytes).digest("hex")!==digest)
      throw new Error("下载文件 SHA256 校验失败");
    return bytes;
  }finally{await handle.close();}
}

async function existingFile(file:string){
  try{await lstat(file);return true;}
  catch(error){if((error as NodeJS.ErrnoException).code==="ENOENT")return false;throw error;}
}

export async function runWebsiteWorkflow(input:{
  plan:WebsiteWorkflow;root:string;reportDirectory:string;credential:{id:string;revision:number};
  vault:WebsiteCredentialVault;allowTestLoopback:boolean;visible:boolean;signal:AbortSignal;
  configureWebsite?:ConfigureWebsite;
  readCheckpoint:()=>Promise<WebsiteCheckpoint|undefined>;
  checkpoint:(state:WebsiteCheckpoint)=>Promise<void>;
  analyze:(text:string)=>Promise<string>;
}) {
  const {plan,signal}=input;
  const root=await realpath(input.root);
  const directory=await realpath(path.resolve(root,input.reportDirectory));
  if(!isScopedResource(root,directory)||!(await lstat(directory)).isDirectory())
    throw new Error("下载与报告目录超出已授权工程");
  let state=await input.readCheckpoint();
  if(state&&(!sha.test(state.sha256)||!["downloading","downloaded","reported"].includes(state.phase)))
    throw new Error("工作流检查点无效，需要人工检查");
  const artifact=(digest:string)=>path.join(directory,"artifact-"+digest+".txt");
  const report=(digest:string)=>path.join(directory,"report-"+digest+".md");
  if(state?.phase==="downloading"){
    if(!await existingFile(artifact(state.sha256)))throw new Error("上次下载是否完成无法确认，需要人工检查");
    await verifyArtifact(artifact(state.sha256),state.sha256);
    state={...state,phase:"downloaded"};
    await input.checkpoint(state);
  }
  if(!state||state.phase==="reported"){
    const browser=new ManagedWebsite(plan.origin,input.visible,signal,input.allowTestLoopback,input.configureWebsite);
    try{
      await browser.login(input.vault,input.credential.id,input.credential.revision,plan.login);
      const version=(await browser.text(plan.version)).trim();
      const sha256=(await browser.text(plan.checksum)).trim().toLowerCase();
      if(!version||version.length>120||!sha.test(sha256))throw new Error("网页版本或下载校验值不可用");
      if(state?.sha256===sha256){
        await verifyArtifact(artifact(sha256),sha256);
        if(!await existingFile(report(sha256)))throw new Error("上次报告已移除，需要人工检查");
        return {unchanged:true,version,report:report(sha256)};
      }
      if(!await existingFile(artifact(sha256))){
        state={version,sha256,phase:"downloading"};
        await input.checkpoint(state);
        const scratch=await mkdtemp(path.join(directory,".lca-download-"));
        try{
          const temporary=path.join(scratch,"download.partial");
          await browser.download(plan.download,temporary);
          await verifyArtifact(temporary,sha256);
          signal.throwIfAborted();
          await link(temporary,artifact(sha256));
        }finally{await rm(scratch,{recursive:true,force:true});}
      }
      await verifyArtifact(artifact(sha256),sha256);
      state={version,sha256,phase:"downloaded"};
      await input.checkpoint(state);
    }finally{await browser.close();}
  }
  const output=report(state.sha256);
  if(await existingFile(output))
    throw new Error("报告文件已存在，当前检查点无法确认其来源");
  const source=await verifyArtifact(artifact(state.sha256),state.sha256);
  if(source.length>100000)throw new Error("文件超过分析输入限制");
  const text=new TextDecoder("utf-8",{fatal:true}).decode(source);
  if(/\x00/.test(text)||input.vault.containsSecret(text))throw new Error("数据文件包含二进制内容或网站凭据");
  signal.throwIfAborted();
  const analysis=await input.analyze(text);
  if(!analysis.trim()||input.vault.containsSecret(analysis))throw new Error("无法保存空报告或含凭据的报告");
  signal.throwIfAborted();
  const temporary=path.join(directory,".report-"+randomUUID()+".tmp");
  try{
    await writeFile(temporary,analysis,{encoding:"utf8",flag:"wx",mode:0o600});
    await link(temporary,output);
    await input.checkpoint({...state,phase:"reported"});
  }finally{await rm(temporary,{force:true});}
  return {unchanged:false,version:state.version,report:output};
}
