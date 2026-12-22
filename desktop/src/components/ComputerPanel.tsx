import {useEffect,useState} from "react";
import "./ComputerPanel.css";

type Target={id:number;title:string;pid:number;hint?:string};
export type PanelEvent=
  | {event:"select";token:string;first:boolean;windows:Target[];apps:string[];model:string;url:string;target:string;result:string;mode:string}
  | {event:"approve";token:string;action:Record<string,unknown>;step:number|string;caption:string}
  | {event:"report";audit:Record<string,unknown>};

const labels:Record<string,string>={click:"点击",double_click:"双击",control:"选择控件",type:"输入文字",
  scroll:"滚动",key:"按键",switch:"切换窗口",done:"完成",stop:"停止"};
const friendly=(line:string)=>line.replace(/\b(click|double_click|control|type|scroll|key|switch)\b/g,key=>labels[key]||key);
function describe(action:Record<string,unknown>){
  const name=String(action.action||"");
  if(!name)return "出现新窗口。请核对左侧画面，确认是否允许继续。";
  const position=typeof action.x==="number"?" ("+action.x+", "+action.y+")":"";
  const detail=action.text??action.id??action.key??action.ticks??"";
  return (labels[name]||name)+position+" "+String(detail);
}
function download(report:Record<string,unknown>){
  const href=URL.createObjectURL(new Blob([JSON.stringify(report,null,2)],{type:"application/json"}));
  const link=document.createElement("a");
  link.href=href;link.download="computer-use-"+Date.now()+".json";
  link.click();window.setTimeout(()=>URL.revokeObjectURL(href),3000);
}

export function ComputerPanel({packet,status,frame,log,busy,onClear,onSent}:{
  packet?:PanelEvent;status:string;frame:string;log:string[];busy:boolean;onClear:()=>void;onSent:(token:string)=>void;
}){
  const [selected,select]=useState<number[]>([]);
  const [aliases,setAliases]=useState<Record<number,string>>({});
  const [mode,setMode]=useState("auto");
  const [steps,setSteps]=useState(24);
  const [text,setText]=useState(false);
  const [ocr,setOcr]=useState(false);
  const [expected,setExpected]=useState("");
  const [seconds,setSeconds]=useState(60);
  const [sending,setSending]=useState(false);
  const [error,setError]=useState("");
  const [search,setSearch]=useState("");
  const token=packet && packet.event!=="report"?packet.token:"";
  useEffect(()=>{select([]);setAliases({});setError("");setSearch("");setSending(false);},[token]);
  async function respond(value:Record<string,unknown>){
    if(sending||!token)return;
    setSending(true);setError("");
    try{
      if(await window.localAgent.computerReply({...value,token}))onSent(token);
      else if(value.launch!=="file"&&value.launch!=="grant")setError("请求已失效，请停止后重试");
    }catch(e){setError(String(e));}finally{setSending(false);}
  }
  const choose=packet?.event==="select"?packet:null;
  const approve=packet?.event==="approve"?packet:null;
  const report=packet?.event==="report"?packet.audit:null;
  const visible=choose?.windows.filter(w=>(w.title+" "+w.pid).toLowerCase().includes(search.trim().toLowerCase()))||[];
  const invalid=!!choose?.first && (steps<1||steps>60||!Number.isInteger(steps)||
    (mode==="watch"&&(!expected.trim()||seconds<5||seconds>600||!Number.isInteger(seconds)))||
    (!!expected.trim()&&!text&&!ocr));
  return <section className="cu" aria-label="电脑操作会话" onKeyDown={e=>{
    if(e.key==="Enter" && e.target instanceof HTMLInputElement)e.preventDefault();
  }}>
    <header><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden>
      <rect x="2" y="3" width="20" height="14" rx="3"/><path d="M8 21h8M12 17v4M8 7l6 3-3 1-1 3z"/></svg>
      <strong>电脑操作</strong>
      <span className="cu-badge">{choose?"选择窗口":approve?"等待确认":busy?"执行中":"已结束"}</span>
      <span className="cu-grow"/>
      {busy?<button type="button" className="cu-stop" onClick={()=>void window.localAgent.computerStop()}>停止 · Esc</button>:
        <button type="button" onClick={onClear}>关闭</button>}
    </header>
    {choose?<div className="cu-content">
      <div className="cu-row"><strong>{choose.first?"选择允许操作的窗口":"选择下一窗口"}</strong>
        <span className="cu-grow"/><button type="button" disabled={sending} onClick={()=>void respond({refresh:true})}>刷新</button>
        <select aria-label="启动程序" value="" disabled={sending} onChange={e=>void respond({launch:e.target.value})}>
          <option disabled value="">打开程序…</option><option value="notepad">记事本</option>
          <option value="calculator">计算器</option><option value="file">启动本机 EXE…</option><option value="grant">授权稍后启动一次…</option>
        </select></div>
      {choose.apps?.length>0&&<p>本次允许模型各启动一次 · {choose.apps.join("、")}</p>}
      {!choose.first&&<p>请求切换到 {choose.target}{choose.result?" · 携带数值 "+choose.result:""}</p>}
      <input type="search" aria-label="搜索窗口" value={search} onChange={e=>setSearch(e.target.value)} placeholder="搜索窗口标题或进程 ID"/>
      <div className="cu-windows">
        {!visible.length&&<p>没有匹配的窗口。打开软件后刷新列表。</p>}
        {visible.map(w=>{
          const order=selected.indexOf(w.id);
          return <div key={w.id} className="cu-target" data-picked={order>=0}>
            <button type="button" aria-pressed={order>=0} title={w.title} disabled={order<0&&selected.length>=8}
              onClick={()=>select(order<0?[...selected,w.id]:selected.filter(id=>id!==w.id))}>
              <span>{order<0?"":order+1}</span><b>{w.title}</b><small>PID {w.pid}</small>
            </button>
            {order>=0&&<input maxLength={40} placeholder={w.hint||"别名（可选）"} aria-label={"别名 "+w.title}
              value={aliases[w.id]||""} onChange={e=>setAliases({...aliases,[w.id]:e.target.value})}/>}
          </div>;
        })}
      </div>
      {choose.first&&<>
        <div className="cu-row"><label>执行方式 <select value={mode} onChange={e=>setMode(e.target.value)}>
          <option value="auto">连续操作</option><option value="confirm">逐步确认</option><option value="observe">只分析一次</option>
          <option value="navigate">自动导航</option><option value="calculator">计算器自动</option><option value="watch">本地观察验收</option>
        </select></label>
        {mode==="watch"?<label>超时（秒） <input type="number" min={5} max={600} value={seconds} onChange={e=>setSeconds(Number(e.target.value))}/></label>:
          <label>最多步数 <input type="number" min={1} max={60} value={steps} onChange={e=>setSteps(Number(e.target.value))}/></label>}</div>
        {mode==="auto"&&<p>授权后自动点击、输入和滚动。无法识别的目标及部分敏感动作会暂停。风险判断可能遗漏，请只选可信测试窗口。</p>}
        <details open={mode==="watch"||undefined}><summary>文字识别与验收</summary>
          <div className="cu-row"><label><input type="checkbox" checked={text} onChange={e=>setText(e.target.checked)}/> UIA 文字</label>
            <label><input type="checkbox" checked={ocr} onChange={e=>setOcr(e.target.checked)}/> Tesseract OCR</label></div>
          <input aria-label="验收文字" value={expected} maxLength={120} onChange={e=>setExpected(e.target.value)} placeholder="出现指定文字后结束（需勾选识别方式）"/>
        </details>
        {invalid&&<p>检查步数、超时和文字识别选项。本地观察需填写验收文字。</p>}
      </>}
      <p className="cu-disclosure">{mode==="watch"?"仅在本机观察，不调用模型。":
        "选定窗口的截图、别名、授权程序名和控件信息将通过明文 HTTP 发送至 "+choose.model+" · "+choose.url+"。请关闭通知并移开敏感内容。"} 按选择顺序从第一个窗口开始。</p>
      <footer><span>已选 {selected.length} / 8</span><span className="cu-grow"/>
        <button className="cu-primary" type="button" disabled={sending||!selected.length||invalid}
          onClick={()=>void respond({ids:selected,aliases,mode,steps,seconds,expected,text,ocr})}>{choose.first?"授权并开始":"授权并继续"}</button>
      </footer>
    </div>:<div className="cu-content">
      <div className="cu-live">
        {frame&&<img src={frame} alt="最近一帧与目标位置"/>}
        <div><strong role="status">{approve?"第 "+approve.step+" 步":friendly(status)}</strong>
          {approve?<><pre>{describe(approve.action)}</pre>
            <button className="cu-primary" type="button" disabled={sending} onClick={()=>void respond({approve:true})}>{approve.caption}</button>
            <button type="button" disabled={sending} onClick={()=>void respond({approve:false})}>拒绝并结束</button></>:
            <>{log.slice(-4).reverse().map((s,i)=><p key={i}>{friendly(s)}</p>)}</>}
        </div>
      </div>
      <footer><span>{busy?"F8 暂停或继续":report?"执行 "+(Array.isArray(report.actions)?report.actions.length:0)+" 步 · "+String(report.model_requests)+" 次推理":""}</span>
        <span className="cu-grow"/>{report&&<button type="button" onClick={()=>download(report)}>导出 JSON 报告</button>}</footer>
      {log.length>0&&<details><summary>全部记录</summary>{log.map((s,i)=><p key={i}>{friendly(s)}</p>)}</details>}
    </div>}
    {error&&<p role="alert">{error}</p>}
  </section>;
}
