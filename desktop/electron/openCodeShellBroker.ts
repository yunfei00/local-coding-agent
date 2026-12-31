import {randomBytes, timingSafeEqual} from "node:crypto";
import {createServer, type IncomingMessage} from "node:http";
import {mkdtemp, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import path from "node:path";

export const SHELL_PERMISSION = "lca_broker_shell";
const TOOL_PLUGIN = String.raw`
export default {
  id: "lca-production-shell",
  async setup(ctx) {
    const {origin, token, maxSeconds} = ctx.options;
    if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin) || !/^[a-f0-9]{64}$/.test(token)) throw Error("Invalid Shell broker");
    const send = (route, body, signal) => fetch(origin + route, {
      method:"POST", headers:{authorization:"Bearer " + token,"content-type":"application/json"},
      body:JSON.stringify(body), redirect:"error", signal,
    });
    await ctx.tool.transform(editor => {
      editor.remove("shell");
      editor.remove("bash");
      editor.add({
        name:"shell",
        description:"Run a foreground PowerShell command in the current project after the desktop approves its exact command and working directory. Keep workdir inside the project. For a user-authorized directory listing, prefer Get-ChildItem -LiteralPath 'absolute path' | Select-Object Name,Length,LastWriteTime. Timeout is in milliseconds, up to "+(maxSeconds*1000)+".",
        input:{type:"object",properties:{command:{type:"string"},workdir:{type:"string"},
          description:{type:"string"},timeout:{type:"integer"}},required:["command"],additionalProperties:false},
        options:{codemode:false,permission:"lca_broker_shell"},
        async execute(input,context) {
          const reply = await send("/run", {
            session:context.sessionID,message:context.messageID,call:context.id,
            command:input.command,cwd:input.workdir ?? ".",
            seconds:input.timeout === undefined ? maxSeconds : Math.max(1, Math.ceil(input.timeout / 1000)),
          },context.signal);
          if (!reply.ok) throw Error("Shell broker rejected or could not confirm the operation");
          const result = await reply.json();
          if (result.error) throw Error(result.error);
          return {content:[result.stdout,result.stderr,"Exit code: "+result.exitCode].filter(Boolean).join("\n"),
            metadata:{exitCode:result.exitCode,stdout:result.stdout,stderr:result.stderr}};
        }
      });
    });
    const inventory = await ctx.tool.list();
    if (inventory.filter(t=>t.id==="shell").length!==1 || inventory.some(t=>t.id==="bash") ||
        inventory.find(t=>t.id==="shell")?.options?.permission!=="lca_broker_shell") throw Error("Shell registry proof missing");
    const ready=await send("/ready",{},AbortSignal.timeout(3000));
    if (!ready.ok) throw Error("Shell broker readiness rejected");
  }
};
`;

export type ShellInvocation = {
  session: string; message: string; call: string; command: string; cwd: string; seconds: number;
};
type ShellResult = {stdout?: string; stderr?: string; exitCode?: number; error?: string};

async function readRequest(req: IncomingMessage): Promise<unknown> {
  if (req.headers["content-type"] !== "application/json") throw new Error("Invalid Shell request content type");
  const parts: Buffer[] = [];
  let length = 0;
  for await (const chunk of req) {
    length += chunk.length;
    if (length > 64 * 1024) throw new Error("Shell request too large");
    parts.push(chunk);
  }
  return JSON.parse(Buffer.concat(parts).toString("utf8"));
}

function invocation(input: unknown): ShellInvocation {
  const value = input as ShellInvocation | null;
  if (!value || Object.keys(value).sort().join(",") !== "call,command,cwd,message,seconds,session"
      || [value.session,value.message,value.call].some(field=>typeof field!=="string"||!/^[a-zA-Z0-9_-]{1,160}$/.test(field))
      || typeof value.command!=="string" || !value.command.trim() || value.command.length>8000 || value.command.includes("\0")
      || typeof value.cwd!=="string" || !value.cwd || value.cwd.length>2048 || value.cwd.includes("\0")
      || !Number.isInteger(value.seconds) || value.seconds<1 || value.seconds>86400) throw new Error("Invalid Shell operation");
  return value;
}

export async function startOpenCodeShellBroker(run:(input:ShellInvocation,signal:AbortSignal)=>Promise<ShellResult>,maxSeconds=120) {
  if(!Number.isInteger(maxSeconds)||maxSeconds<1||maxSeconds>86400)throw new Error("Invalid Shell budget");
  const directory = await mkdtemp(path.join(tmpdir(),"lca-shell-plugin-"));
  const token = randomBytes(32).toString("hex");
  const authorization = Buffer.from("Bearer "+token);
  const active = new Set<Promise<void>>();
  const controller = new AbortController();
  let ready = false;
  let closing: Promise<void> | undefined;
  const server = createServer((req,res) => {
    const actual = Buffer.from(req.headers.authorization ?? "");
    if (controller.signal.aborted || actual.length!==authorization.length || !timingSafeEqual(actual,authorization)) {
      res.writeHead(403,{connection:"close"}).end();
      return;
    }
    if (req.method!=="POST" || (req.url!=="/ready" && req.url!=="/run")) {
      res.writeHead(404,{connection:"close"}).end();
      return;
    }
    const disconnect = new AbortController();
    res.once("close",()=>disconnect.abort());
    const signal = AbortSignal.any([controller.signal,disconnect.signal]);
    const work=(async()=>{
      const payload=await readRequest(req);
      signal.throwIfAborted();
      if(req.url==="/ready"){
        ready=true;
        res.writeHead(204).end();
        return;
      }
      if(!ready)throw new Error("Shell plugin is not ready");
      const input=invocation(payload);
      const result=await run({...input,seconds:Math.min(input.seconds,maxSeconds)},signal);
      if(!signal.aborted)res.writeHead(200,{"content-type":"application/json"}).end(JSON.stringify(result));
    })().catch(()=>{
      if(!res.destroyed)res.writeHead(403,{connection:"close"}).end();
    });
    active.add(work);
    void work.finally(()=>active.delete(work));
  });
  server.requestTimeout=10_000;
  const close=()=>closing??=(async()=>{
    controller.abort();
    const closed=new Promise<void>((resolve,reject)=>{
      if(!server.listening){resolve();return;}
      server.close(error=>error?reject(error):resolve());
      server.closeAllConnections();
    });
    await Promise.all([closed,...active]);
    await rm(directory,{recursive:true,force:true});
  })();
  try {
    await writeFile(path.join(directory,"package.json"),JSON.stringify({name:"lca-production-shell",type:"module"}),{flag:"wx"});
    await writeFile(path.join(directory,"server.js"),TOOL_PLUGIN,{flag:"wx"});
    await new Promise<void>((resolve,reject)=>{
      server.once("error",reject);
      server.listen(0,"127.0.0.1",()=>{server.removeListener("error",reject);resolve();});
    });
    const origin="http://127.0.0.1:"+(server.address() as {port:number}).port;
    return {plugins:["-opencode.tool.shell",{package:directory,options:{origin,token,maxSeconds}}],isReady:()=>ready,close};
  } catch(error) {
    await close();
    throw error;
  }
}
