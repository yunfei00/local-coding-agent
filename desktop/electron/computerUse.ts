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
  const {context_window, max_output_tokens, temperature, ollama_thinking} = profile;
  return {
    url, model: profile.model_id, task: input.trim(),
    ...(context_window == null ? {} : {num_ctx: context_window}),
    ...(max_output_tokens == null ? {} : {num_predict: max_output_tokens}),
    ...(temperature == null ? {} : {temperature}),
    ...(ollama_thinking === "on" || ollama_thinking === "off" ? {think: ollama_thinking === "on"} : {}),
  };
}

export function computerFrame(line:string):string|undefined {
  if(!line.startsWith("@frame:") || line.length>256000)return;
  const payload=line.slice(7);
  if(!payload.startsWith("/9j/") || !/^[A-Za-z0-9+/]+={0,2}$/.test(payload))return;
  return "data:image/jpeg;base64,"+payload;
}

export type PanelReply=(reply:unknown)=>boolean;

export function launchComputer(worker:{executable:string;args:string[]}, request:ReturnType<typeof computerRequest>,
                               signal:AbortSignal, progress:(message:string)=>void, connect?:(respond:PanelReply)=>void):Promise<string> {
  return new Promise((resolve,reject)=>{
    signal.throwIfAborted();
    const child=spawn(worker.executable,worker.args,{windowsHide:true,
      env:{...process.env,PYTHONUTF8:"1",PYTHONIOENCODING:"utf-8",PYTHONUNBUFFERED:"1",LCA_DESKTOP_PID:String(process.pid)}});
    let pending="";
    connect?.(value=>{
      if(!pending || !value || typeof value!=="object" || signal.aborted || !child.stdin.writable)return false;
      const answer=value as Record<string,unknown>;
      if(answer.token!==pending)return false;
      const line=JSON.stringify(answer);
      if(line.length>8192)return false;
      pending="";
      child.stdin.write(line+"\n");
      return true;
    });
    const cancel=()=>{child.kill();};
    signal.addEventListener("abort",cancel,{once:true});
    let last="",failure="";
    child.on("error",()=>reject(new Error("无法启动电脑操作执行器")));
    child.stdin.on("error",()=>{failure="无法传递任务";});
    createInterface({input:child.stdout}).on("line",line=>{
      if(line.startsWith("@panel:")){
        try {
          const packet=JSON.parse(line.slice(7));
          if(packet.event==="select" || packet.event==="approve"){
            if(!/^[a-f0-9]{24}$/.test(packet.token)||pending)throw new Error();
            pending=packet.token;
          }else if(packet.event!=="report")throw new Error();
          if(!signal.aborted)progress(line);
        }catch{failure="无效桌面会话事件";child.kill();}
        return;
      }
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
    child.stdin.write(JSON.stringify(request)+"\n");
  });
}
