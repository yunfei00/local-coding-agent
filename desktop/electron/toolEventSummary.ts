type Data = Record<string, unknown>;
type ToolStatus = "preparing" | "running" | "completed" | "failed" | "cancelled";

export type NativeToolEvent = {
  callId: string;
  name?: string;
  input?: Data;
  status: ToolStatus;
  text?: string;
  message?: string;
  errorCode?: string;
  durationMs?: number;
  exitCode?: number;
};

function record(value: unknown): Data | undefined {
  return value && typeof value==="object" && !Array.isArray(value) ? value as Data : undefined;
}
function id(value: unknown) {
  return typeof value==="string" && /^[A-Za-z0-9_.:-]{1,128}$/.test(value) ? value : undefined;
}
function textContent(value: unknown) {
  return Array.isArray(value) ? value.filter(item=>item?.type==="text" && typeof item.text==="string").slice(0,8)
    .map(item=>item.text.slice(0,4000)).join("\n").slice(0,8000) : undefined;
}

export function summarizeToolEvent(type: string, data: Data): NativeToolEvent | undefined {
  const call = id(data.id ?? data.callID ?? data.toolCallID);
  if (!call) return;
  const assistant = id(data.assistantMessageID);
  const name = id(data.name ?? data.toolName ?? data.tool);
  const metadata = record(data.metadata);
  const status = ({
    "session.tool.input.started":"preparing",
    "session.tool.called":"running",
    "session.tool.success":"completed",
    "session.tool.failed":"failed",
  } as const)[type as "session.tool.called"];
  if (!status) return;
  return {callId:assistant ? assistant+":"+call : call,name,input:record(data.input),status,
    text:textContent(data.content),message:typeof record(data.error)?.message==="string"?String(record(data.error)?.message):undefined,
    exitCode:typeof metadata?.exit==="number"?metadata.exit:typeof metadata?.exitCode==="number"?metadata.exitCode:undefined};
}

export function recoverOpenCodeTools(context: unknown, messageId: string, appended: ReadonlySet<string>) {
  const messages = record(context)?.data;
  if (!Array.isArray(messages) || messages.length>10000) return [];
  const start=messages.findIndex(item=>item?.type==="user" && item.id===messageId);
  if (start<0) return [];
  const tools:NativeToolEvent[]=[];
  for (const message of messages.slice(start+1)) {
    if (message?.type==="idle" || (message?.type==="user" && !appended.has(message.id))) break;
    if (message?.type!=="assistant" || !Array.isArray(message.content)) continue;
    for (const part of message.content) {
      if (part?.type!=="tool") continue;
      const state=record(part.state);
      if (state?.status!=="completed" && state?.status!=="error") continue;
      const tool=summarizeToolEvent(state.status==="completed"?"session.tool.success":"session.tool.failed",{
        id:part.id,assistantMessageID:message.id,name:part.name,input:state.input,content:state.content,metadata:state.metadata,
        error:typeof state.error==="string"?{message:state.error}:state.error,
      });
      if (!tool) continue;
      const time=record(part.time);
      const timestamp=(value:unknown)=>typeof value==="number"?value:typeof value==="string"?Date.parse(value):NaN;
      const start=timestamp(time?.ran ?? time?.start ?? time?.started ?? time?.created);
      const end=timestamp(time?.end ?? time?.completed);
      if (Number.isFinite(end-start) && end>=start) tool.durationMs=end-start;
      tools.push(tool);
    }
  }
  return tools;
}

export function redactToolData(tool:NativeToolEvent, secrets:Iterable<string>): NativeToolEvent {
  const clean=(value:string)=>{
    for(const secret of secrets) if(secret) value=value.replaceAll(secret,"<REDACTED>");
    return value.replace(/(Bearer\s+)[^\s,;]+/gi,"$1<REDACTED>")
      .replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g,"<REDACTED>")
      .replace(/((?:api[_-]?key|password|secret|token)["']?\s*[:=]\s*)[^\s,;]+/gi,"$1<REDACTED>")
      .replace(/(https?:\/\/)[^\s/@]+:[^\s/@]+@/gi,"$1<REDACTED>@").slice(0,8000);
  };
  const cleanValue=(value:unknown,depth:number):unknown=>{
    if(typeof value==="string")return clean(value);
    if(depth>=4)return "<已省略>";
    if(Array.isArray(value))return value.slice(0,25).map(item=>cleanValue(item,depth+1));
    const data=record(value);
    if(data)return Object.fromEntries(Object.entries(data).slice(0,30).map(([key,item])=>[
      clean(key).slice(0,120),
      /api[_-]?key|password|secret|credential|authorization|cookie|token|^(?:env|content|patchtext|oldstring|newstring)$/i.test(key)
        ? "<已隐去>" : cleanValue(item,depth+1),
    ]));
    return value;
  };
  return {...tool,input:cleanValue(tool.input,0) as Data|undefined,text:tool.text&&clean(tool.text),message:tool.message&&clean(tool.message)};
}
