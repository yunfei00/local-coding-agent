import {createHash,randomUUID} from "node:crypto";
import {readFile,rename,rm,writeFile} from "node:fs/promises";

export type ExecutionSettings={mode:"unlimited"|"unlimited-online"|"custom";firstResponseSeconds:number;idleSeconds:number};
export type OnlineExecutionScope="foreground"|"website"|"draft";
export const defaultExecutionSettings:ExecutionSettings={mode:"unlimited",firstResponseSeconds:600,idleSeconds:300};

export function parseExecutionSettings(value:unknown):ExecutionSettings{
  const input=value as Partial<ExecutionSettings>|null;
  if(!input||!(input.mode==="unlimited"||input.mode==="unlimited-online"||input.mode==="custom")||
    !Number.isInteger(input.firstResponseSeconds)||input.firstResponseSeconds!<5||input.firstResponseSeconds!>3600||
    !Number.isInteger(input.idleSeconds)||input.idleSeconds!<5||input.idleSeconds!>1800)
    throw new Error("无效的执行策略或模型等待时间");
  return {mode:input.mode,firstResponseSeconds:input.firstResponseSeconds!,idleSeconds:input.idleSeconds!};
}

export async function readExecutionSettings(file:string){
  try{return parseExecutionSettings(JSON.parse(await readFile(file,"utf8")));}
  catch(error){if((error as NodeJS.ErrnoException).code==="ENOENT")return defaultExecutionSettings;throw error;}
}

export async function writeExecutionSettings(file:string,value:unknown){
  const parsed=parseExecutionSettings(value);
  await writeJson(file,parsed);
  return parsed;
}

const approvalFormat=/^[A-Za-z0-9_-]{1,128}:[A-Za-z0-9_-]{1,100}:(foreground|website|draft):[a-f0-9]{64}$/;
export function onlineApprovalKey(project:string,scope:OnlineExecutionScope,profile:{model_profile_id:string},connection:unknown){
  const hash=createHash("sha256").update(JSON.stringify([project,scope,profile,connection])).digest("hex");
  const key=[project,profile.model_profile_id,scope,hash].join(":");
  if(!approvalFormat.test(key))throw new Error("在线执行授权范围无效");
  return key;
}

export async function readOnlineApprovals(file:string):Promise<string[]>{
  try{
    const value:unknown=JSON.parse(await readFile(file,"utf8"));
    if(!Array.isArray(value)||value.length>256||value.some(key=>typeof key!=="string"||!approvalFormat.test(key)))
      throw new Error("在线执行授权记录无效");
    return value;
  }catch(error){if((error as NodeJS.ErrnoException).code==="ENOENT")return [];throw error;}
}

export async function writeOnlineApprovals(file:string,value:readonly string[]){
  await writeJson(file,[...new Set(value)].slice(-256));
}

async function writeJson(file:string,value:unknown){
  const temporary=file+"."+randomUUID()+".tmp";
  try{
    await writeFile(temporary,JSON.stringify(value),{encoding:"utf8",flag:"wx",mode:0o600});
    await rename(temporary,file);
  }finally{await rm(temporary,{force:true});}
}
