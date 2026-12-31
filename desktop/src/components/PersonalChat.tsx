import {useEffect,useRef,useState} from "react";
import {MessageContent} from "./MessageContent";
import {Icon} from "./Icon";
import {ConversationRail} from "./ConversationRail";
import {Modal} from "./Modal";
import {type Chat,type Line,restoreChats,serializeChats} from "../lib/chatHistory";

export type Area="project"|"chat"|"plugins"|"finance"|"space";
export type ChatChoice={name:string;display_name?:string;connection_name?:string;model_id?:string;enabled?:boolean};
export function usePersonalChat(){
  const [area,show]=useState<Area>("project");
  const [chats,render]=useState<Chat[]>([]);
  const latest=useRef<Chat[]>([]);
  const revision=useRef<string|undefined>(undefined);
  const [loaded,markLoaded]=useState(false);
  const [storageError,warnStorage]=useState("");
  const writes=useRef(Promise.resolve());
  function set(next:Chat[]){
    latest.current=next;
    render(next);
  }
  useEffect(()=>{
    let live=true;
    window.localAgent.personalData("chats").then(data=>{
      if(!live)return;
      const restored=restoreChats(data.content);
      revision.current=data.revision;
      set([...latest.current,...restored]);
    }).catch(()=>{if(live)warnStorage("无法读取加密聊天记录，本次聊天只在内存中保留，原文件未覆盖。");})
      .finally(()=>{if(live)markLoaded(true);});
    return ()=>{live=false;};
  },[]);
  function persist(next:Chat[]) {
    if(revision.current===undefined)return Promise.resolve();
    const content=serializeChats(next);
    const pending=writes.current.then(async()=>{
      const result=await window.localAgent.personalData("chats",revision.current,content);
      revision.current=result.revision;
      warnStorage("");
    });
    writes.current=pending.catch(e=>warnStorage("最新聊天变更未保存。"+explain(e)));
    return pending;
  }
  const [current,pick]=useState("");
  const [sending,start]=useState("");
  const currentRequest=useRef("");
  const chat=chats.find(c=>c.id===current);
  const select=(id:string)=>{pick(id);show("chat");};
  function create(model:string,draft=""){
    if(sending)return;
    const id=crypto.randomUUID();
    set([{id,model,draft,title:"新聊天",lines:[]},...latest.current.filter(c=>c.draft||c.lines.length)]);
    select(id);
  }
  const edit=(id:string,fn:(value:Chat)=>Chat)=>set(latest.current.map(c=>c.id===id?fn(c):c));
  async function remove(id:string){
    if(currentRequest.current)throw new Error("请先停止生成");
    const rest=latest.current.filter(c=>c.id!==id);
    if(latest.current.find(c=>c.id===id)?.lines.length)await persist(rest);
    set(latest.current.filter(c=>c.id!==id));
    if(id===current){
      pick(rest[0]?.id||"");
      if(area==="chat"&&!rest.length)show("project");
    }
  }
  async function send(model:string){
    if(!chat||!model||!chat.draft.trim()||currentRequest.current||!loaded)return;
    const id=crypto.randomUUID(),ask=chat.draft.trim(),owner=chat.id;
    // Each turn uses a fresh, deny-all OpenCode session. Replay complete turns only.
    const history=chat.lines.flatMap((line,i)=>line.role==="agent"&&!line.error&&line.text?
      [{question:chat.lines[i-1].text,answer:line.text}]:[]);
    const prompt=history.length?"以下是本次聊天的历史记录（JSON）：\n"+JSON.stringify(history)+"\n当前提问：\n"+ask:ask;
    if(new TextEncoder().encode(prompt).length>65536){
      setWarning("聊天记录和本次问题合计超过 64 KiB。请精简内容或新建聊天。");
      return;
    }
    setWarning("");currentRequest.current=id;start(id);
    edit(owner,c=>({...c,model,draft:"",title:c.lines.length?c.title:ask.replace(/\s+/g," ").slice(0,45),
      lines:[...c.lines,{role:"user",id:crypto.randomUUID(),text:ask},{role:"agent",id,text:""}]}));
    void persist(latest.current);
    function update(fn:(line:Line)=>Line){edit(owner,c=>({...c,lines:c.lines.map(l=>l.id===id?fn(l):l)}));}
    const off=window.localAgent.onPersonalText((key,text)=>{if(key===id)update(l=>({...l,text:l.text+text}));});
    try{
      const outcome=await window.localAgent.personalChat(id,model,prompt);
      if(outcome==="cancelled")update(l=>({...l,error:"已停止生成"}));
      else update(l=>l.text.trim()?l:{...l,error:"没有收到有效回复"});
    }catch(e){
      update(l=>({...l,error:explain(e)}));
      edit(owner,c=>({...c,draft:c.draft||ask}));
    }finally{
      off();
      await persist(latest.current).catch(()=>{ /* persist reports storage errors */ });
      currentRequest.current="";start("");
    }
  }
  const [warning,setWarning]=useState("");
  useEffect(()=>setWarning(""),[current]);
  return {area,show,chats,create,select,current,chat,remove,sending,warning,send,edit,storageError,loaded};
}
export type Personal=ReturnType<typeof usePersonalChat>;
export function explain(error:unknown){
  return String(error instanceof Error?error.message:error).replace(/^Error invoking remote method '[^']+': (Error: )?/,"");
}

export function PersonalChat({state,models,defaultModel,ready,settings,saveNote,projects,addToProject}:{
  state:Personal;models:ChatChoice[];defaultModel:string;ready:boolean;settings:()=>void;saveNote:(text:string)=>Promise<void>;
  projects:{id:string;name:string;path:string}[];addToProject:(id:string)=>Promise<void>;
}){
  const chat=state.chat!;
  const scroll=useRef<HTMLElement>(null);
  const input=useRef<HTMLTextAreaElement>(null);
  const [notice,notify]=useState("");
  const [choosing,choose]=useState(false);
  const [moving,move]=useState(false);
  const [moveError,report]=useState("");
  async function transfer(projectId?:string){
    if(moving||state.sending)return;
    move(true);report("");
    try{
      if(!projectId){
        const result=await window.localAgent.openProject(chat.model);
        if(result.canceled)return;
        projectId=(result.event?.payload?.project as {id?:string}|undefined)?.id;
      }
      if(!projectId)throw new Error("无法打开目标项目");
      await addToProject(projectId);
      choose(false);
    }catch(e){report(explain(e));}
    finally{move(false);}
  }
  const follow=useRef(true);
  const available=models.filter(m=>m.enabled!==false&&m.name!=="auto");
  const chosen=chat.model||defaultModel;
  const model=available.some(m=>m.name===chosen)?chosen:"";
  useEffect(()=>{input.current?.focus();follow.current=true;notify("");},[chat.id]);
  useEffect(()=>{const host=scroll.current;if(host&&follow.current)host.scrollTop=host.scrollHeight;},[chat.lines]);
  const submit=()=>{if(ready&&!state.sending){follow.current=true;void state.send(model);}};
  return <div className="personal-page personal-chat">
    <header className="personal-top"><Icon name="chat"/><strong>{chat.title}</strong>
      {chat.lines.length>0&&<button type="button" disabled={!ready||!!state.sending||moving}
        onClick={()=>{report("");choose(true);}}><Icon name="folder"/>添加到项目</button>}
    </header>
    {choosing&&<Modal className="personal-dialog" title="添加到项目" busy={moving} onClose={()=>choose(false)}>
      <p>选择项目后，这段聊天会移入项目历史，沿用项目的权限设置。草稿保留在输入框，之前的消息不会重新执行。</p>
      <div className="chat-projects">
        {projects.map(p=><button key={p.id} type="button" disabled={moving} title={p.path} onClick={()=>void transfer(p.id)}>
          <Icon name="folder"/><span>{p.name}<small>{p.path}</small></span>
        </button>)}
        <button type="button" disabled={moving} onClick={()=>void transfer()}><Icon name="plus"/>选择其他项目文件夹…</button>
      </div>
      {moveError&&<p role="alert">{moveError}</p>}
    </Modal>}
    <div className="conversation-shell">
      <section className="conversation has-questions" ref={scroll} onScroll={e=>{
        const el=e.currentTarget;follow.current=el.scrollHeight-el.scrollTop-el.clientHeight<60;
      }}>
        {!chat.lines.length?<div className="personal-welcome">
          <h1>有什么可以帮你？</h1><p>聊天保存在本机。添加到项目后，可继续使用项目工具。</p>
        </div>:<div className="message-list">
          {chat.lines.map(line=><div className={"message "+line.role} key={line.id} data-question={line.role==="user"?line.id:undefined}>
            {line.text?<MessageContent text={line.text} markdown={line.role==="agent"} privateChat
              actions={line.role==="agent"&&!line.error&&line.id!==state.sending&&
                <button className="save-note" onClick={()=>void saveNote(line.text).then(()=>notify("已保存到资料空间"),e=>notify(explain(e)))}>保存到资料空间</button>}
            />:!line.error&&"正在回复…"}
            {line.error&&<p role="alert">{line.error}</p>}
          </div>)}
        </div>}
      </section>
      <ConversationRail key={chat.id} scroll={scroll} questions={chat.lines.filter(l=>l.role==="user")}/>
    </div>
    <form className="composer" onSubmit={e=>{e.preventDefault();submit();}}>
      {state.storageError&&<div role="alert">{state.storageError}</div>}
      {(state.warning||notice)&&<div role="status">{state.warning||notice}</div>}
      <textarea ref={input} value={chat.draft} aria-label="聊天输入" placeholder="询问任何问题" onKeyDown={event=>{
        if(event.key==="Enter"&&!event.shiftKey&&!event.nativeEvent.isComposing){event.preventDefault();submit();}
      }} onChange={e=>{const draft=e.target.value;state.edit(chat.id,c=>({...c,draft}));}}/>
      <div className="composer-row">
        <select className="model-select" aria-label="聊天模型" value={model} disabled={!!state.sending}
          onChange={e=>{const model=e.target.value;state.edit(chat.id,c=>({...c,model}));}}>
          {!model&&<option value="">请选择模型</option>}
          {available.map(m=><option key={m.name} value={m.name}>{[m.connection_name,m.display_name||m.model_id||m.name].filter(Boolean).join(" / ")}</option>)}
        </select>
        {!available.length&&<button type="button" onClick={settings}>配置模型</button>}
        {state.sending?<button className="stop-button" type="button" onClick={()=>void window.localAgent.cancelPersonal(state.sending)}>停止</button>:
          <button className="send-button" type="submit" disabled={!ready||!state.loaded||!chat.draft.trim()||!model}>发送</button>}
      </div>
    </form>
  </div>;
}

export function ChatList({state,disabled}:{state:Personal;disabled:boolean}){
  const [closing,close]=useState("");
  const [busy,wait]=useState(false);
  const [error,warn]=useState("");
  if(!state.chats.length)return null;
  return <div className="chat-history-list"><h4>聊天</h4>
    {state.chats.map(chat=><div key={chat.id} className={state.area==="chat"&&state.current===chat.id?"chosen":""}>
      <button disabled={disabled} aria-label={"切换到聊天 "+chat.title} onClick={()=>state.select(chat.id)} title={chat.title}>{chat.title}</button>
      <button aria-label={"删除聊天 "+chat.title} disabled={disabled} onClick={()=>{warn("");if(chat.draft||chat.lines.length)close(chat.id);else void state.remove(chat.id);}}>×</button>
    </div>)}
    {closing&&<Modal title="删除此聊天？" busy={busy} onClose={()=>close("")}>
      <p>本机的聊天记录和草稿将被删除，已保存到资料空间的内容不受影响。</p>
      {error&&<p role="alert">{error}</p>}
      <footer className="modal-actions"><button disabled={busy} onClick={()=>close("")}>取消</button>
        <button disabled={busy} onClick={async()=>{wait(true);try{await state.remove(closing);close("");}
          catch(e){warn(explain(e));}finally{wait(false);}}}>确认删除</button></footer>
    </Modal>}
  </div>;
}
