import {spawn} from "node:child_process";
import {createInterface} from "node:readline";
import type {ModelCatalog} from "./openCodeConfig";

export function computerRequest(catalog:ModelCatalog, selection:unknown, input:unknown) {
  if(typeof input!=="string" || !input.trim() || input.length>4000)
    throw new Error("请输入 1 至 4000 字的操作任务");
  const profile=catalog.profiles.find(p=>"profile:"+p.model_profile_id===selection);
  const connection=catalog.connections.find(c=>c.connection_id===profile?.connection_id);
  if(!profile || !connection?.enabled || connection.provider_type!=="ollama")
    throw new Error("请在模型下拉框选择一个已启用的 Ollama 视觉模型，不能使用自动路由");
  const url=connection.base_url.trim().replace(/\/+$/,"").replace(/\/(api|v1)$/,"")
    .replace(/^http:\/\/localhost(?=:|$)/i,"http://127.0.0.1");
  if(!/^http:\/\/(?:127\.|10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)[\d.]+(?::\d+)?$/.test(url))
    throw new Error("电脑操作仅支持本机或内网 IPv4 的 HTTP Ollama 地址");
  return {url,model:profile.model_id,task:input.trim()};
}

export function computerFrame(line:string):string|undefined {
  if(!line.startsWith("@frame:") || line.length>256000)return;
  const payload=line.slice(7);
  if(!payload.startsWith("/9j/") || !/^[A-Za-z0-9+/]+={0,2}$/.test(payload))return;
  return "data:image/jpeg;base64,"+payload;
}

export function launchComputer(python:string, script:string, request:ReturnType<typeof computerRequest>,
                               signal:AbortSignal, progress:(message:string)=>void):Promise<string> {
  return new Promise((resolve,reject)=>{
    signal.throwIfAborted();
    const child=spawn(python,["-I","-X","utf8","-u",script,"--desktop"],{windowsHide:true,
      env:{...process.env,LCA_DESKTOP_PID:String(process.pid)}});
    const cancel=()=>{child.kill();};
    signal.addEventListener("abort",cancel,{once:true});
    let last="",failure="";
    child.on("error",()=>reject(new Error("无法启动项目 Python，请先运行 uv sync --locked")));
    child.stdin.on("error",()=>{failure="无法传递任务";});
    createInterface({input:child.stdout}).on("line",line=>{
      if(line.startsWith("@frame:")){
        const frame=computerFrame(line);
        if(frame && !signal.aborted) progress(frame);
        return;
      }
      last=line.slice(0,1024);
      if(!signal.aborted) progress(last);
    });
    createInterface({input:child.stderr}).on("line",line=>{failure=line.slice(0,512);});
    child.once("close",code=>{
      signal.removeEventListener("abort",cancel);
      if(signal.aborted) resolve("已停止电脑操作");
      else if(code!==0) reject(new Error(failure||"电脑操作进程异常退出"));
      else resolve(last||"电脑操作结束");
    });
    child.stdin.end(JSON.stringify(request));
  });
}
