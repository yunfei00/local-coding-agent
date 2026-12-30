import {useEffect,useRef,useState} from "react";
import {MessageContent} from "./MessageContent";
import {Icon} from "./Icon";
import {ConversationRail} from "./ConversationRail";
import {Modal} from "./Modal";

type Line={id:string;role:"user"|"agent";text:string;error?:string};
type Chat={id:string;draft:string;model:string;lines:Line[];title:string};
export type Area="project"|"chat"|"plugins"|"finance"|"space";
export type ChatChoice={name:string;display_name?:string;connection_name?:string;model_id?:string;enabled?:boolean};
export function usePersonalChat(){
  const [area,show]=useState<Area>("project");
  const [chats,set]=useState<Chat[]>([]);
  const [current,pick]=useState("");
  const [sending,start]=useState("");
  const currentRequest=useRef("");
  const chat=chats.find(c=>c.id===current);
  const select=(id:string)=>{pick(id);show("chat");};
  function create(model:string,draft=""){
    if(sending)return;
    const id=crypto.randomUUID();
    set(prev=>[{id,model,draft,title:"新聊天",lines:[]},...prev.filter(c=>c.draft||c.lines.length)]);
    select(id);
  }
  const edit=(id:string,fn:(value:Chat)=>Chat)=>set(all=>all.map(c=>c.id===id?fn(c):c));
  function remove(id:string){
    const rest=chats.filter(c=>c.id!==id);
    set(rest);
    if(id===current){
      pick(rest[0]?.id||"");
      if(area==="chat"&&!rest.length)show("project");
    }
  }
  async function send(model:string){
    if(!chat||!model||!chat.draft.trim()||currentRequest.current)return;
    const id=crypto.randomUUID(),ask=chat.draft.trim(),owner=chat.id;
    // Each turn uses a fresh, deny-all OpenCode session. Replay complete turns only.
    const history=chat.lines.flatMap((line,i)=>line.role==="agent"&&!line.error&&line.text?
      [{question:chat.lines[i-1].text,answer:line.text}]:[]);
    const prompt=history.length?"以下是本次临时聊天的历史记录（JSON）：\n"+JSON.stringify(history)+"\n当前提问：\n"+ask:ask;
    if(new TextEncoder().encode(prompt).length>65536){
      setWarning("聊天记录和本次问题合计超过 64 KiB。请精简内容或新建聊天。");
      return;
    }
    setWarning("");currentRequest.current=id;start(id);
    edit(owner,c=>({...c,model,draft:"",title:c.lines.length?c.title:ask.replace(/\s+/g," ").slice(0,45),
      lines:[...c.lines,{role:"user",id:crypto.randomUUID(),text:ask},{role:"agent",id,text:""}]}));
    function update(fn:(line:Line)=>Line){edit(owner,c=>({...c,lines:c.lines.map(l=>l.id===id?fn(l):l)}));}
    const off=window.localAgent.onPersonalText((key,text)=>{if(key===id)update(l=>({...l,text:l.text+text}));});
    try{
      const outcome=await window.localAgent.personalChat(id,model,prompt);
      if(outcome==="cancelled")update(l=>({...l,error:"已停止生成"}));
    }catch(e){
      update(l=>({...l,error:explain(e)}));
      edit(owner,c=>({...c,draft:c.draft||ask}));
    }finally{off();currentRequest.current="";start("");}
  }
  const [warning,setWarning]=useState("");
  useEffect(()=>setWarning(""),[current]);
  return {area,show,chats,create,select,current,chat,remove,sending,warning,send,edit};
}
export type Personal=ReturnType<typeof usePersonalChat>;
export function explain(error:unknown){
  return String(error instanceof Error?error.message:error).replace(/^Error invoking remote method '[^']+': (Error: )?/,"");
}

export function PersonalChat({state,models,defaultModel,ready,settings,saveNote}:{
  state:Personal;models:ChatChoice[];defaultModel:string;ready:boolean;settings:()=>void;saveNote:(text:string)=>Promise<void>;
}){
  const chat=state.chat!;
  const scroll=useRef<HTMLElement>(null);
  const input=useRef<HTMLTextAreaElement>(null);
  const [notice,notify]=useState("");
  const follow=useRef(true);
  const available=models.filter(m=>m.enabled!==false&&m.name!=="auto");
  const chosen=chat.model||defaultModel;
  const model=available.some(m=>m.name===chosen)?chosen:"";
  useEffect(()=>{input.current?.focus();follow.current=true;notify("");},[chat.id]);
  useEffect(()=>{const host=scroll.current;if(host&&follow.current)host.scrollTop=host.scrollHeight;},[chat.lines]);
  const submit=()=>{if(ready&&!state.sending){follow.current=true;void state.send(model);}};
  return <div className="personal-page personal-chat">
    <header className="personal-top"><Icon name="chat"/><strong>{chat.title}</strong><span>临时聊天</span></header>
    <div className="conversation-shell">
      <section className="conversation has-questions" ref={scroll} onScroll={e=>{
        const el=e.currentTarget;follow.current=el.scrollHeight-el.scrollTop-el.clientHeight<60;
      }}>
        {!chat.lines.length?<div className="personal-welcome">
          <h1>有什么可以帮你？</h1><p>不关联工程，不调用工程工具。关闭此聊天或退出应用后清空。</p>
        </div>:<div className="message-list">
          {chat.lines.map(line=><div className={"message "+line.role} key={line.id} data-question={line.role==="user"?line.id:undefined}>
            {line.text?<MessageContent text={line.text} markdown={line.role==="agent"} privateChat/>:!line.error&&"正在回复…"}
            {line.error&&<p role="alert">{line.error}</p>}
            {line.role==="agent"&&line.text&&!line.error&&line.id!==state.sending&&
              <button className="save-note" onClick={()=>void saveNote(line.text).then(()=>notify("已保存到资料空间"),e=>notify(explain(e)))}>保存到资料空间</button>}
          </div>)}
        </div>}
      </section>
      <ConversationRail key={chat.id} scroll={scroll} questions={chat.lines.filter(l=>l.role==="user")}/>
    </div>
    <form className="composer" onSubmit={e=>{e.preventDefault();submit();}}>
      {(state.warning||notice)&&<div role="status">{state.warning||notice}</div>}
      <textarea ref={input} value={chat.draft} aria-label="临时聊天输入" placeholder="询问任何问题" onKeyDown={event=>{
        if(event.key==="Enter"&&!event.shiftKey&&!event.nativeEvent.isComposing){event.preventDefault();submit();}
      }} onChange={e=>{const draft=e.target.value;state.edit(chat.id,c=>({...c,draft}));}}/>
      <div className="composer-row">
        <select className="model-select" aria-label="临时聊天模型" value={model} disabled={!!state.sending}
          onChange={e=>{const model=e.target.value;state.edit(chat.id,c=>({...c,model}));}}>
          {!model&&<option value="">请选择模型</option>}
          {available.map(m=><option key={m.name} value={m.name}>{[m.connection_name,m.display_name||m.model_id||m.name].filter(Boolean).join(" / ")}</option>)}
        </select>
        {!available.length&&<button type="button" onClick={settings}>配置模型</button>}
        {state.sending?<button className="stop-button" type="button" onClick={()=>void window.localAgent.cancelPersonal(state.sending)}>停止</button>:
          <button className="send-button" type="submit" disabled={!ready||!chat.draft.trim()||!model}>发送</button>}
      </div>
    </form>
  </div>;
}

export function ChatList({state,disabled}:{state:Personal;disabled:boolean}){
  const [closing,close]=useState("");
  if(!state.chats.length)return null;
  return <div className="temporary-list"><h4>临时聊天</h4>
    {state.chats.map(chat=><div key={chat.id} className={state.area==="chat"&&state.current===chat.id?"chosen":""}>
      <button disabled={disabled} aria-label={"切换到临时聊天 "+chat.title} onClick={()=>state.select(chat.id)} title={chat.title}>{chat.title}</button>
      <button aria-label={"清除临时聊天 "+chat.title} disabled={disabled} onClick={()=>chat.draft||chat.lines.length?close(chat.id):state.remove(chat.id)}>×</button>
    </div>)}
    {closing&&<Modal title="清除此聊天？" onClose={()=>close("")}>
      <p>消息和草稿将被清除，已保存到资料空间的内容不受影响。</p>
      <footer className="modal-actions"><button onClick={()=>close("")}>取消</button>
        <button onClick={()=>{state.remove(closing);close("");}}>确认清除</button></footer>
    </Modal>}
  </div>;
}
