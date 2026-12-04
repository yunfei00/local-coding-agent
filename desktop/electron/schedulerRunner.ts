export type ScheduledRun = {
  run_id:string; id:string; kind:"reminder"|"smart"|"program"; title:string; body:string; timeout:number;
  project_id:string | null; profile_id:string | null; target_file:string; expected:string;
  scope:[string,{model_profile_id:string;model_id:string},{connection_id:string;base_url:string;provider_type:string}] | string | null;
  options?:{read_paths?:string[];report_dir?:string;include_git?:boolean;skills?:string[];mcp_actions?:string[];
    native_skill?:{name:string;scope:string;digest?:string;parameters?:unknown};
    notify_success?:boolean;notify_failure?:boolean;workflow?:unknown;trial?:boolean};
};
export type ScheduledResult = {state:"succeeded"|"failed"|"partial"|"waiting_approval"|"interrupted"; code?:string; result?:string; model?:string; retryable?:boolean;
  details?:{model_requests:number;reserved_requests?:number;attempts?:unknown[];output_file?:string;cwd?:string;
    reported_token_usage?:{requests:number;input:number;output:number;total:number}}};

/** The data-service lock owns a profile; only it can atomically claim from SQLite. */
export class SchedulerRunner {
  private timer?: ReturnType<typeof setInterval>;
  private checking = false;
  private stopped = false;
  private active=new Map<string,{controller:AbortController;done:Promise<void>;kind:ScheduledRun["kind"]}>();
  private pendingResults=new Map<string,Record<string,unknown>>();
  constructor(private readonly io: {
    ready:()=>boolean; smartAvailable:()=>boolean;
    busyProjects?:()=>string[];
    proxyEnvironment?:()=>Promise<Record<string,string>>;
    request:(operation:string,payload?:Record<string,unknown>)=>Promise<Record<string,unknown>>;
    execute:(run:ScheduledRun,signal:AbortSignal)=>Promise<ScheduledResult>;
    reportError:()=>void;
    notify?:(run:ScheduledRun,state:unknown,code:unknown)=>void;
  }) {}

  start() {
    if (this.timer || this.stopped) return;
    this.timer=setInterval(()=>void this.tick(),1500);
    void this.tick();
  }
  async tick() {
    if (this.checking || this.stopped || !this.io.ready()) return;
    this.checking=true;
    try {
      for(const [id, operation] of this.active) {
        if(operation.kind!=="program" && !(await this.io.request("active",{id})).active)
          operation.controller.abort("AUTH_OR_STATE_CHANGED");
      }
      for(const [id,result] of this.pendingResults) {
        await this.io.request("finish",result);
        this.pendingResults.delete(id);
      }
      const {run}=await this.io.request("claim",{smart:this.io.smartAvailable(),busy_projects:this.io.busyProjects?.()??[],
        proxy:await this.io.proxyEnvironment?.()??{}});
      if (!run) return;
      const task=run as ScheduledRun;
      const controller=new AbortController();
      this.active.set(task.run_id,{controller,done:this.run(task,controller),kind:task.kind});
      if (this.stopped) controller.abort("APP_QUIT");
    } catch {
      for(const operation of this.active.values()) operation.controller.abort("DATA_SERVICE_LOST");
      this.io.reportError();
    } finally {this.checking=false;}
  }
  private async run(task:ScheduledRun,controller:AbortController) {
    if(task.kind==="program") {
      try {
        let status:Record<string,unknown>|undefined;
        while(!controller.signal.aborted && (status=await this.io.request("program_status",{id:task.run_id})).running)
          await new Promise(resolve=>setTimeout(resolve,500));
        if(controller.signal.aborted) await this.io.request("program_stop",{id:task.run_id});
        else this.io.notify?.(task,status?.state,status?.code);
      } catch {this.io.reportError();}
      finally {this.active.delete(task.run_id);}
      return;
    }
    const deadline=task.timeout>0?setTimeout(()=>controller.abort("TIMEOUT"),task.timeout*1000):undefined;
    let result:ScheduledResult;
    try {result=await this.io.execute(task,controller.signal);}
    catch {result={state:"failed",code:"EXECUTION_FAILED"};}
    finally {clearTimeout(deadline);}
    if (controller.signal.aborted) {
      const reason=controller.signal.reason;
      result={state:reason==="TIMEOUT"?"failed":"interrupted",code:typeof reason==="string"?reason:"INTERRUPTED",
        ...(result.details?{details:result.details}:{})};
    }
    try {
      // A reconnect may permit a pending final write, but never re-executes its effect.
      await this.io.request("finish",{id:task.run_id,...result});
      if(task.kind==="smart"&&!result.retryable)this.io.notify?.(task,result.state,result.code);
    } catch {
      this.pendingResults.set(task.run_id,{id:task.run_id,...result});
      this.io.reportError();
    } finally {this.active.delete(task.run_id);}
  }
  async stop() {
    this.stopped=true;
    if(this.timer) clearInterval(this.timer);
    while(this.checking) await new Promise(resolve=>setTimeout(resolve,25));
    const operations=[...this.active.values()];
    for(const operation of operations) operation.controller.abort("APP_QUIT");
    await Promise.allSettled(operations.map(operation=>operation.done));
  }
}
