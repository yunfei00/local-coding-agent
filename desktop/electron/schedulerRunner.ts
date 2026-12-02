export type ScheduledRun = {
  run_id:string; id:string; kind:"reminder"|"smart"; title:string; body:string; timeout:number;
  project_id:string | null; profile_id:string | null; target_file:string; expected:string;
  scope:[string,{model_profile_id:string;model_id:string},{connection_id:string;base_url:string;provider_type:string}] | null;
};
export type ScheduledResult = {state:"succeeded"|"failed"|"partial"|"waiting_approval"|"interrupted"; code?:string; result?:string; model?:string; retryable?:boolean};

/** The data-service lock owns a profile; only it can atomically claim from SQLite. */
export class SchedulerRunner {
  private timer?: ReturnType<typeof setInterval>;
  private checking = false;
  private stopped = false;
  private active?: {id:string; controller:AbortController; done:Promise<void>};
  private pendingResult?: Record<string,unknown>;
  constructor(private readonly io: {
    ready:()=>boolean; smartAvailable:()=>boolean;
    request:(operation:string,payload?:Record<string,unknown>)=>Promise<Record<string,unknown>>;
    execute:(run:ScheduledRun,signal:AbortSignal)=>Promise<ScheduledResult>;
    reportError:()=>void;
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
      if (this.active) {
        if (!(await this.io.request("active",{id:this.active.id})).active) this.active.controller.abort("AUTH_OR_STATE_CHANGED");
        return;
      }
      if (this.pendingResult) {
        await this.io.request("finish",this.pendingResult);
        this.pendingResult=undefined;
      }
      const {run}=await this.io.request("claim",{smart:this.io.smartAvailable()});
      if (!run) return;
      const task=run as ScheduledRun;
      const controller=new AbortController();
      this.active={id:task.run_id,controller,done:this.run(task,controller)};
      if (this.stopped) controller.abort("APP_QUIT");
    } catch {
      this.active?.controller.abort("DATA_SERVICE_LOST");
      this.io.reportError();
    } finally {this.checking=false;}
  }
  private async run(task:ScheduledRun,controller:AbortController) {
    const deadline=setTimeout(()=>controller.abort("TIMEOUT"),task.timeout*1000);
    let result:ScheduledResult;
    try {result=await this.io.execute(task,controller.signal);}
    catch {result={state:"failed",code:"EXECUTION_FAILED"};}
    finally {clearTimeout(deadline);}
    if (controller.signal.aborted) {
      const reason=controller.signal.reason;
      result={state:reason==="TIMEOUT"?"failed":"interrupted",code:typeof reason==="string"?reason:"INTERRUPTED"};
    }
    try {
      // A reconnect may permit a pending final write, but never re-executes its effect.
      await this.io.request("finish",{id:task.run_id,...result});
    } catch {
      this.pendingResult={id:task.run_id,...result};
      this.io.reportError();
    } finally {this.active=undefined;}
  }
  async stop() {
    this.stopped=true;
    if(this.timer) clearInterval(this.timer);
    while(this.checking) await new Promise(resolve=>setTimeout(resolve,25));
    this.active?.controller.abort("APP_QUIT");
    await this.active?.done;
  }
}
