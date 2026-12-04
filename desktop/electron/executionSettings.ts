import {randomUUID} from "node:crypto";
import {readFile,rename,rm,writeFile} from "node:fs/promises";

export type ExecutionSettings={mode:"unlimited"|"custom";firstResponseSeconds:number;idleSeconds:number};
export const defaultExecutionSettings:ExecutionSettings={mode:"unlimited",firstResponseSeconds:600,idleSeconds:300};

export function parseExecutionSettings(value:unknown):ExecutionSettings{
  const input=value as Partial<ExecutionSettings>|null;
  if(!input||!(input.mode==="unlimited"||input.mode==="custom")||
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
  const temporary=file+"."+randomUUID()+".tmp";
  try{
    await writeFile(temporary,JSON.stringify(parsed),{encoding:"utf8",flag:"wx",mode:0o600});
    await rename(temporary,file);
    return parsed;
  }finally{await rm(temporary,{force:true});}
}
