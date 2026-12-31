import {randomUUID} from "node:crypto";

type Result = "allow_once" | "deny" | "expired" | "cancelled";
type Ticket = {id:string;turnId:string;threadId:string;expiresAt:number};
type Pending = Ticket & {finish:(status:Result)=>Result};

// The broker owns these requests. Their IDs never belong to the Python approval queue.
export class ShellApprovals {
  private readonly pending = new Map<string, Pending>();

  constructor(private readonly closed:(ticket:Ticket,status:Result)=>void) {}

  request(turnId:string, threadId:string, signal:AbortSignal, show:(ticket:Ticket)=>void):Promise<Result> {
    if (signal.aborted) return Promise.resolve("cancelled");
    const timeout = 240_000;
    const id = "shell_" + randomUUID();
    const ticket = {id,turnId,threadId,expiresAt:Date.now()+timeout};
    return new Promise<Result>((resolve,reject)=>{
      const cancel = ()=>finish("cancelled");
      const finish = (status:Result):Result=>{
        if (!this.pending.delete(id)) return "cancelled";
        clearTimeout(timer);
        signal.removeEventListener("abort",cancel);
        if (signal.aborted) status="cancelled";
        else if (Date.now() >= ticket.expiresAt) status="expired";
        resolve(status);
        this.closed(ticket,status);
        return status;
      };
      const timer = setTimeout(()=>finish("expired"),timeout);
      signal.addEventListener("abort",cancel,{once:true});
      this.pending.set(id,{...ticket,finish});
      try { show(ticket); }
      catch(error) { reject(error); cancel(); }
    });
  }

  respond(id:string, turnId:string|undefined, decision:"allow_once"|"allow_turn"|"deny") {
    const pending=this.pending.get(id);
    if (!pending) return "closed";
    if (pending.turnId!==turnId || !["allow_once","allow_turn","deny"].includes(decision))
      throw new Error("审批与当前任务不匹配或决定无效");
    return pending.finish(decision==="deny"?"deny":"allow_once");
  }
}
