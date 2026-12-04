import { mkdtemp, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { acquireEngineLease } from "./engineLease";
import { SchedulerRunner, type ScheduledRun } from "./schedulerRunner";

const job: ScheduledRun = {run_id:"run",id:"task",kind:"smart",title:"Test",body:"",timeout:5,
  project_id:"project",profile_id:"model",target_file:"receipt.txt",expected:"CANARY",scope:null};

afterEach(()=>vi.useRealTimers());

test("the foreground execution lease keeps a due smart task queued until release", async ()=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),"lca-scheduler-lease-"));
  const release=await acquireEngineLease(directory);
  let claimed=false;
  const execute=vi.fn(async()=>({state:"succeeded" as const}));
  const runner=new SchedulerRunner({
    ready:()=>true,
    smartAvailable:()=>!existsSync(path.join(directory,"engine-execution.lock")),
    request:async(op,payload)=>{
      if(op==="claim" && payload?.smart && !claimed) {
        claimed=true;
        return {run:job};
      }
      return {};
    },
    execute,
    reportError:()=>{},
  });
  try {
    await runner.tick();
    expect(execute).not.toHaveBeenCalled();
    await release();
    await runner.tick();
    expect(execute).toHaveBeenCalledTimes(1);
  } finally {
    await runner.stop();
    await release();
    await rm(directory,{recursive:true,force:true});
  }
});

test("timeout aborts the operation and retries only the final database write on reconnect",async ()=>{
  vi.useFakeTimers();
  const finishes:unknown[]=[];
  const execute=vi.fn(async (_run:ScheduledRun, signal:AbortSignal)=>{
    await new Promise<void>(resolve=>signal.addEventListener("abort",()=>resolve(),{once:true}));
    return {state:"succeeded" as const,details:{model_requests:2,attempts:[{id:"primary",status:"failed",reason:"connection"}]}};
  });
  let claimed=false;
  const runner=new SchedulerRunner({
    ready:()=>true,
    smartAvailable:()=>true,
    request:async (op,payload)=>{
      if(op==="claim" && !claimed) {claimed=true;return {run:job};}
      if(op==="finish") {
        finishes.push(payload);
        if(finishes.length===1) throw new Error("data service disconnected");
      }
      return {};
    },
    execute,
    reportError:()=>{},
  });
  try {
    await runner.tick();
    await vi.advanceTimersByTimeAsync(5_000);
    await runner.tick();
    expect(execute).toHaveBeenCalledTimes(1);
    expect(finishes).toEqual(Array(2).fill({id:job.run_id,state:"failed",code:"TIMEOUT",
      details:{model_requests:2,attempts:[{id:"primary",status:"failed",reason:"connection"}]}}));
  } finally {await runner.stop();}
});

test("an unbounded schedule stays active until the user stops it",async()=>{
  vi.useFakeTimers();
  let claimed=false;
  let executionSignal:AbortSignal|undefined;
  const finish=vi.fn();
  const runner=new SchedulerRunner({
    ready:()=>true,smartAvailable:()=>true,reportError:()=>{},
    request:async(operation,payload)=>{
      if(operation==="claim"&&!claimed){claimed=true;return {run:{...job,timeout:0}};}
      if(operation==="finish")finish(payload);
      return {active:true};
    },
    execute:async(_job,signal)=>{
      executionSignal=signal;
      await new Promise<void>(resolve=>signal.addEventListener("abort",()=>resolve(),{once:true}));
      return {state:"interrupted"};
    },
  });
  try{
    await runner.tick();
    await vi.advanceTimersByTimeAsync(60*60_000);
    expect(executionSignal?.aborted).toBe(false);
    expect(finish).not.toHaveBeenCalled();
  }finally{await runner.stop();}
  expect(executionSignal?.aborted).toBe(true);
  expect(finish).toHaveBeenCalledWith({id:job.run_id,state:"interrupted",code:"APP_QUIT"});
});
