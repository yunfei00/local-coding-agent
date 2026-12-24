// Cleanup is a prerequisite, not a finally side effect. An unknown result is
// not an exit receipt; callers must retain the execution lease.
export type CleanupStep = readonly [resource:string, stop:()=>Promise<unknown>];

export class OwnedCleanupError extends Error {
  constructor(readonly resources:readonly string[],readonly evidence:readonly string[]=[]) {
    super("无法确认执行资源清理，保留任务锁："+resources.join(", "));
  }
}

export async function cleanupOwnedResources(steps:readonly CleanupStep[]):Promise<void>{
  const failed:string[]=[], evidence:string[]=[];
  for(const [resource,stop] of steps){
    try{await stop();}catch(error){
      failed.push(resource);
      if(error instanceof OwnedCleanupError)evidence.push(...error.evidence);
    }
  }
  if(failed.length)throw new OwnedCleanupError(failed,evidence);
}

export async function finishOwnedExecution(steps:readonly CleanupStep[],
  afterCleanup?:()=>Promise<unknown>,
  release?:(()=>Promise<unknown>)&{retain?:(reason:string,evidence?:readonly string[])=>Promise<void>}):Promise<void>{
  try{
    await cleanupOwnedResources(steps);
    // A failed or lost verification response is also an unknown ownership state.
    await afterCleanup?.();
    await release?.();
  }catch(error){
    const owned=error instanceof OwnedCleanupError?error:undefined;
    await release?.retain?.(owned?.resources.join(", ")??"Finalization acknowledgement unknown",owned?.evidence).catch(()=>{});
    throw error;
  }
}

export function confirmedHostExit(value:unknown,token:string,pid:number):boolean{
  if(!value||typeof value!=="object")return false;
  const proof=value as Record<string,unknown>;
  return proof.token===token&&proof.host_pid===pid&&proof.state==="clean"&&
    proof.confirmed_exit===true&&proof.active_processes===0;
}
