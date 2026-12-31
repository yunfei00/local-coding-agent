import {useEffect,useRef,useState,type ComponentProps} from "react";
import {Icon} from "./Icon";
import {Modal} from "./Modal";
import {ChatList,type Personal} from "./PersonalChat";
import {Search} from "./Management";

const links={
  search:["搜索聊天","search"],plugins:["插件","plugin"],finance:["财务","wallet"],space:["资料空间","library"],
  tasks:["任务中心","task"],skills:["技能中心","layers"],mcp:["MCP 工具","branch"],keys:["凭据管理","key"]
} as const satisfies Record<string,readonly [string,ComponentProps<typeof Icon>["name"]]>;
type Link=keyof typeof links;
const all=Object.keys(links) as Link[];
const defaults={order:all,pinned:all.slice(0,6)};
const storage="lca-sidebar-items-v1";
function preferences(){
  try{
    const value=JSON.parse(localStorage.getItem(storage)??"null");
    if(Array.isArray(value?.order)&&Array.isArray(value.pinned))
      return {order:[...new Set<Link>([...value.order.filter((x:Link)=>all.includes(x)),...all])],
        pinned:all.filter(k=>value.pinned.includes(k))};
  }catch{/* A damaged preference must not hide the navigation. */}
  return defaults;
}
type Pick={title:string;detail:string;select:()=>void};
export function PersonalNav({state,blocked,newChat,tasks,skills,settings,threads}:{
  state:Personal;blocked:boolean;newChat:()=>void;tasks:()=>void;skills:()=>void;
  settings:(target:"mcp"|"credentials")=>void;threads:Pick[];
}){
  const [prefs,save]=useState(preferences);
  const [editing,edit]=useState<typeof prefs>();
  const [query,search]=useState("");
  const [finding,find]=useState(false);
  const [more,expand]=useState(false);
  const menu=useRef<HTMLDivElement>(null);
  const moving=useRef<Link|undefined>(undefined);
  const disabled=blocked||!!state.sending;
  useEffect(()=>{
    function outside(event:PointerEvent){if(!menu.current?.contains(event.target as Node))expand(false);}
    function shortcut(event:KeyboardEvent){
      if(event.key==="Escape")expand(false);
      if(disabled||document.querySelector("dialog[open], .settings-panel")||!event.ctrlKey||event.altKey||event.shiftKey)return;
      if(event.key.toLowerCase()==="n"){event.preventDefault();newChat();}
      if(event.key.toLowerCase()==="k"){event.preventDefault();search("");find(true);}
    }
    document.addEventListener("pointerdown",outside);document.addEventListener("keydown",shortcut);
    return ()=>{document.removeEventListener("pointerdown",outside);document.removeEventListener("keydown",shortcut);};
  },[disabled,newChat]);
  function navigate(key:Link){
    expand(false);
    switch(key){
      case "search":search("");find(true);break;
      case "tasks":tasks();break;
      case "skills":skills();break;
      case "mcp":settings("mcp");break;
      case "keys":settings("credentials");break;
      default:state.show(key);
    }
  }
  function move(key:Link,index:number){
    if(!editing||index<0||index>=all.length)return;
    const order=editing.order.filter(k=>k!==key);order.splice(index,0,key);edit({...editing,order});
  }
  const item=(key:Link)=><button key={key} className="scheduler-entry" aria-current={state.area===key?"page":undefined}
    disabled={!!state.sending||(blocked&&key!=="tasks"&&key!=="skills")} onClick={()=>navigate(key)}>
    <Icon name={links[key][1]}/>{links[key][0]}{key==="search"&&<kbd aria-hidden="true">Ctrl K</kbd>}
  </button>;
  const rest=prefs.order.filter(key=>!prefs.pinned.includes(key));
  const results=finding?[...state.chats.map(c=>({title:c.title,detail:"独立聊天",select:()=>state.select(c.id)})),...threads]
    .filter(t=>(t.title+" "+t.detail).toLowerCase().includes(query.trim().toLowerCase())):[];
  return <>
    <nav className="personal-nav" aria-label="快捷入口">
      <button className="scheduler-entry" onClick={newChat} disabled={disabled} title="独立聊天，不关联任何工程">
        <Icon name="compose"/>新聊天<kbd aria-hidden="true">Ctrl N</kbd>
      </button>
      {prefs.order.filter(key=>prefs.pinned.includes(key)).map(item)}
      <div ref={menu} className="personal-more">
        <button className="scheduler-entry" aria-label="更多功能" aria-expanded={more} onClick={()=>expand(!more)}><Icon name="more"/>更多</button>
        {more&&<div className="personal-popover">
          {rest.map(item)}
          <button className="scheduler-entry" onClick={()=>{edit(prefs);expand(false);}}><Icon name="sidebar"/>自定义边栏</button>
        </div>}
      </div>
    </nav>
    <ChatList state={state} disabled={disabled}/>
    {editing&&<Modal className="personal-dialog" title="自定义边栏" onClose={()=>edit(undefined)}>
      <p>拖动调整顺序。取消勾选的入口可以在「更多」中找到。</p>
      <div className="nav-editor">
        {editing.order.map((key,i)=><div key={key} draggable onDragStart={()=>{moving.current=key;}}
          onDragOver={e=>e.preventDefault()} onDragEnd={()=>{moving.current=undefined;}}
          onDrop={e=>{e.preventDefault();if(moving.current)move(moving.current,i);}}>
          <span className="drag-grip">⠿</span><Icon name={links[key][1]}/>
          <label><input type="checkbox" checked={editing.pinned.includes(key)} onChange={e=>edit({...editing,
            pinned:e.target.checked?[...editing.pinned,key]:editing.pinned.filter(k=>k!==key)})}/>{links[key][0]}</label>
          <button aria-label={"上移"+links[key][0]} disabled={!i} onClick={()=>move(key,i-1)}>↑</button>
          <button aria-label={"下移"+links[key][0]} disabled={i===all.length-1} onClick={()=>move(key,i+1)}>↓</button>
        </div>)}
      </div>
      <footer><button onClick={()=>edit(defaults)}>恢复默认</button><button onClick={()=>edit(undefined)}>取消</button>
        <button className="primary" onClick={()=>{localStorage.setItem(storage,JSON.stringify(editing));save(editing);edit(undefined);}}>完成</button></footer>
    </Modal>}
    {finding&&<Modal className="personal-dialog" title="搜索聊天" onClose={()=>find(false)}>
      <Search label="搜索聊天标题或工程" value={query} change={search}/>
      <div className="nav-results">{results.map((t,i)=><button key={i} onClick={()=>{find(false);t.select();}}>
        <Icon name="chat"/><strong>{t.title}</strong><small>{t.detail}</small></button>)}
        {!results.length&&<p>没有匹配的会话</p>}</div>
    </Modal>}
  </>;
}
