import fs,{mkdir,writeFile,readFile,rmdir,realpath} from "node:fs/promises";
import {randomUUID} from "node:crypto";
import {setTimeout as delay} from "node:timers/promises";
import path from "node:path";

// Same on-disk protocol as agent/core/engine_lease.py.
// A dead owner does not prove its child processes have stopped.
export type EngineLease=(()=>Promise<void>) & {retain:(reason:string,evidence?:readonly string[])=>Promise<void>};
export async function acquireEngineLease(dataDir:string):Promise<EngineLease>{
  await mkdir(dataDir,{recursive:true});
  const lock=path.join(await realpath(dataDir),"engine-execution.lock");
  const owner=path.join(lock,"owner");
  const token=process.pid+":"+randomUUID().replace(/-/g,"");
  try {
    await mkdir(lock);
  } catch(error) {
    if((error as NodeJS.ErrnoException).code!=="EEXIST")throw error;
    const previous=await readFile(owner,"ascii").catch(()=>"");
    const match=/^([1-9][0-9]*):[a-f0-9]{32}$/.exec(previous);
    let state="锁归属未知";
    if(match){
      const pid=Number(match[1]);
      if(Number.isSafeInteger(pid)&&pid<=2147483647){
        try{process.kill(pid,0);state="所属进程仍存在 (PID "+pid+")";}
        catch(probe){state=(probe as NodeJS.ErrnoException).code==="ESRCH"?"所属进程已退出 (PID "+pid+")，可能存在残留子进程":"无法确认所属进程 (PID "+pid+")";}
      }
    }
    throw new Error("引擎执行锁已存在："+state+"。请关闭其他实例并确认相关任务及子进程已停止，再清理残留锁目录："+lock);
  }
  try {
    await writeFile(owner,token,{flag:"wx",encoding:"ascii"});
  } catch(error) {
    // Only remove an empty directory created by this acquisition.
    await rmdir(lock).catch(()=>{});
    throw error;
  }
  let released=false,retained=false;
  const release=async()=>{
    if(released)return;
    // On Windows the freshly written owner file may still be busy after a skill install.
    // Retry only the unlink, never the protected operation or a different owner's lock.
    for(let attempt=0;;attempt++){
      if(retained)throw new Error("Engine lease retained for recovery");
      if(await readFile(owner,"ascii")!==token)throw new Error("Engine lease ownership changed");
      try{await fs.unlink(owner);break;}
      catch(error){
        if((error as NodeJS.ErrnoException).code!=="EBUSY"||attempt>=3)throw error;
        await delay(50*2**attempt);
      }
    }
    await rmdir(lock);
    released=true;
  };
  return Object.assign(release,{retain:async(reason:string,evidence:readonly string[]=[])=>{
    if(released)throw new Error("Engine lease already released");
    retained=true;
    if(await readFile(owner,"ascii")!==token)throw new Error("Engine lease ownership changed");
    // No commands, model outputs, or configuration secrets in this record.
    await writeFile(path.join(lock,"diagnostic.json"),JSON.stringify({
      at:new Date().toISOString(),reason:reason.slice(0,300),evidence:evidence.slice(0,20),
    }),{flag:"wx",encoding:"utf8"}).catch(error=>{
      if((error as NodeJS.ErrnoException).code!=="EEXIST")throw error;
    });
  }});
}
