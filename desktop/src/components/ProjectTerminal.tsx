import {useEffect,useRef,useState} from "react";
import {Terminal} from "@xterm/xterm";
import {FitAddon} from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import {Icon} from "./Icon";

function shellTheme(light:boolean){
  return light?{background:"#ffffff",foreground:"#171717",cursor:"#171717",selectionBackground:"#cce4ff",
    green:"#18724c",brightGreen:"#197044",yellow:"#956000",brightYellow:"#935800",blue:"#185ab2",brightBlue:"#215bbe",
    cyan:"#11646e",brightCyan:"#08717a",white:"#494949",brightWhite:"#171717"}:
    {background:"#181818",foreground:"#eeeeee",cursor:"#eeeeee",selectionBackground:"#424956"};
}

function Session({projectId,visible,light}:{projectId:string;visible:boolean;light:boolean}){
  const host=useRef<HTMLDivElement>(null);
  const instance=useRef<Terminal|undefined>(undefined);
  const [problem,setProblem]=useState("");
  useEffect(()=>{
    const target=host.current!;
    const terminal=new Terminal({cursorBlink:true,fontFamily:'Consolas, "Microsoft YaHei", monospace',fontSize:14,
      scrollback:5000,theme:shellTheme(light),allowProposedApi:false});
    const fit=new FitAddon();
    terminal.loadAddon(fit);
    terminal.open(target);
    instance.current=terminal;
    const id=crypto.randomUUID();
    let closing=false,ready=false,started=false;
    const failed=(e:unknown)=>{if(!closing)setProblem(String(e));};
    const api=window.localAgent;
    const unsubscribe=api.onTerminalOutput((owner,data,exit)=>{
      if(owner!==id||closing)return;
      if(exit!==undefined){
        ready=false;
        terminal.write("\r\n[终端已退出，退出码 "+exit+"]\r\n");
        return;
      }
      terminal.write(data,()=>{if(!closing)void api.terminalControl(id,"ack",data.length).catch(failed);});
    });
    terminal.onData(data=>{
      if(!ready)return;
      for(let offset=0;offset<data.length;offset+=32768)
        void api.terminalControl(id,"input",data.slice(offset,offset+32768)).catch(failed);
    });
    terminal.onResize(({cols,rows})=>{if(ready)void api.terminalControl(id,"resize",cols,rows).catch(failed);});
    terminal.attachCustomKeyEventHandler(event=>{
      if(event.ctrlKey&&event.code==="Backquote")return false;
      if(event.type==="keydown"&&event.ctrlKey&&event.key.toLowerCase()==="c"&&terminal.hasSelection()){
        event.preventDefault();
        void navigator.clipboard.writeText(terminal.getSelection()).catch(failed);
        terminal.clearSelection();
        return false;
      }
      return true;
    });
    const observer=new ResizeObserver(()=>{
      if(closing||!target.clientWidth||!target.clientHeight)return;
      fit.fit();
      if(started)return;
      started=true;
      void api.openTerminal(id,projectId,terminal.cols,terminal.rows).then(()=>{
        if(closing)return;
        ready=true;
        void api.terminalControl(id,"resize",terminal.cols,terminal.rows).catch(failed);
        if(target.clientWidth)terminal.focus();
      }).catch(failed);
    });
    observer.observe(target);
    return ()=>{
      closing=true;observer.disconnect();unsubscribe();
      if(started)void api.terminalControl(id,"close").catch(()=>{});
      terminal.dispose();instance.current=undefined;
    };
  },[projectId]);
  useEffect(()=>{
    if(instance.current)instance.current.options.theme=shellTheme(light);
  },[light]);
  useEffect(()=>{if(visible)instance.current?.focus();},[visible]);
  return <div className="terminal-session" hidden={!visible}>
    {problem&&<div className="error-banner" role="alert">{problem}</div>}
    <div ref={host} className="terminal-screen"/>
  </div>;
}

export default function ProjectTerminal({projectId,visible,light,hide,close}:{
  projectId:string;visible:boolean;light:boolean;hide:()=>void;close:()=>void;
}){
  const [tabs,setTabs]=useState([1]);
  const [active,setActive]=useState(1);
  const count=useRef(1);
  const tabList=useRef<HTMLDivElement>(null);
  useEffect(()=>{
    if(visible)tabList.current?.querySelector(".selected")?.scrollIntoView({block:"nearest",inline:"nearest"});
  },[active,visible]);
  function add(){
    const next=++count.current;
    setTabs([...tabs,next]);setActive(next);
  }
  function remove(id:number){
    if(tabs.length===1){close();return;}
    const rest=tabs.filter(t=>t!==id);
    setTabs(rest);
    if(id===active)setActive(rest[Math.max(0,tabs.indexOf(id)-1)]);
  }
  return <aside className="terminal-dock" hidden={!visible} aria-label="工程终端">
    <header>
      <div className="terminal-tabs" ref={tabList}>
        {tabs.map(id=><div key={id} className={active===id?"selected":""}>
          <button aria-pressed={active===id} onClick={()=>setActive(id)}><Icon name="terminal"/>终端 {id}</button>
          <button aria-label={"关闭终端 "+id} title="关闭并结束终端" onClick={()=>remove(id)}>×</button>
        </div>)}
      </div>
      <button disabled={tabs.length>=4} className="icon-button" title="新建终端" aria-label="新建终端" onClick={add}><Icon name="plus"/></button>
      <button className="icon-button" title="隐藏终端，保留进程" aria-label="隐藏终端" onClick={hide}><Icon name="sidebar"/></button>
    </header>
    {tabs.map(id=><Session key={id} visible={active===id&&visible} projectId={projectId} light={light}/>)}
    <small>使用当前系统账户运行 · 输入和输出不发送给模型</small>
  </aside>;
}
