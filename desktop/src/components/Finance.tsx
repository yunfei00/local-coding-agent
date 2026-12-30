import {useRef,useState} from "react";
import {Icon} from "./Icon";
import {Modal} from "./Modal";
import {Search} from "./Management";
import {dateKey,download,emptyLedger,importCSV,ledgerCSV,parseMoney,summarize,useVault,type Entry} from "../lib/personal";
import {explain} from "./PersonalChat";

const money=(cents:number)=>new Intl.NumberFormat("zh-CN",{style:"currency",currency:"CNY"}).format(cents/100);
const format=(cents:number)=>(Math.abs(cents)/100).toFixed(2);
export function Finance({ask}:{ask:(prompt:string)=>void}){
  const {data,save,loading,error,warn}=useVault("finance",emptyLedger);
  const [month,period]=useState(dateKey().slice(0,7));
  const [account,filter]=useState("");
  const [query,search]=useState("");
  const [edit,open]=useState<Entry>();
  const [amount,change]=useState("");
  const [expense,direction]=useState(true);
  const [budget,setBudget]=useState<string>();
  const [batch,preview]=useState<Entry[]>();
  const picker=useRef<HTMLInputElement>(null);
  const accounts=[...new Set(data.entries.map(e=>e.account))];
  const rows=data.entries.filter(e=>e.date.startsWith(month)&&(!account||e.account===account)).sort((a,b)=>b.date.localeCompare(a.date));
  const visible=rows.filter(e=>[e.memo,e.account,e.category].join(" ").toLowerCase().includes(query.toLowerCase()));
  const totals=summarize(rows),cap=data.budgets[month]??0;
  const fail=error&&<p role="alert">{error}</p>;
  function start(entry?:Entry){
    warn("");open(entry??{id:"",date:dateKey().startsWith(month)?dateKey():month+"-01",category:"",account:account||"现金",memo:"",cents:0});
    change(entry?format(entry.cents):"");direction(!entry||entry.cents<0);
  }
  async function record(){
    if(!edit||!edit.category.trim()||!edit.account.trim()||!edit.date)return;
    try{
      const cents=parseMoney(amount)*(expense?-1:1);
      if(!cents)throw new Error("金额必须大于零");
      const next={...edit,id:edit.id||crypto.randomUUID(),account:edit.account.trim(),category:edit.category.trim(),cents};
      if(await save({...data,entries:[next,...data.entries.filter(e=>e.id!==next.id)]})){
        period(next.date.slice(0,7));filter("");search("");open(undefined);
      }
    }catch(e){warn(explain(e));}
  }
  return <div className="personal-content">
    <header><div><h1>财务</h1><p>本机账本 · 人民币 · 由系统账户加密保存</p></div>
      <button onClick={()=>picker.current?.click()} disabled={loading}><Icon name="import"/>导入账单</button>
      <button className="primary" disabled={loading} onClick={()=>start()}><Icon name="plus"/>记一笔</button>
    </header>
    <input hidden ref={picker} type="file" accept=".csv" onChange={async e=>{
      const file=e.target.files?.[0];e.target.value="";if(!file)return;
      try{if(file.size>2*1024*1024)throw new Error("账单不能超过 2 MiB");warn("");preview(importCSV(await file.text()));}
      catch(cause){warn(explain(cause));}
    }}/>
    {!edit&&budget===undefined&&!batch&&fail}
    <div className="personal-bar">
      <input type="month" aria-label="账单月份" value={month} onChange={e=>{if(e.target.value)period(e.target.value);}}/>
      <select value={account} aria-label="选择账户" onChange={e=>filter(e.target.value)}>
        <option value="">所有账户</option>{accounts.map(a=><option key={a}>{a}</option>)}
      </select>
      <button className="subtle" disabled={loading} onClick={()=>download(new Blob(["\uFEFF"+ledgerCSV(rows)],{type:"text/csv;charset=utf-8"}),month+"-账单.csv")}>
        {rows.length?"导出本月账单":"下载 CSV 模板"}</button>
    </div>
    <section className="balance">
      <div><span>本月结余</span><strong>{money(totals.net)}</strong></div>
      <div><span>收入</span><strong>{money(totals.income)}</strong></div>
      <div><span>支出</span><strong>{money(totals.expense)}</strong></div>
    </section>
    {!account&&<section className="personal-box">
      <div className="personal-bar"><h2>月度预算</h2>
        {!!cap&&<span>{totals.expense>cap?"超出 ":"剩余 "}{money(Math.abs(cap-totals.expense))} / {money(cap)}</span>}
        <button disabled={loading} onClick={()=>{warn("");setBudget(cap?format(cap):"");}}>设置预算</button>
      </div>
      {cap>0?<progress aria-label="预算使用" max={cap} value={Math.min(cap,totals.expense)}/>:<p>设定本月支出上限，查看还可使用的金额。</p>}
    </section>}
    {!!totals.categories.length&&<section className="personal-box"><div className="personal-bar">
      <h2>支出分类</h2><button title="只填入汇总数据，由你核对后发送" onClick={()=>ask("请帮我梳理以下收支数据。\n月份："+month+
        "\n收入："+money(totals.income)+"，支出："+money(totals.expense)+"\n"+totals.categories.map(([label,c])=>label+" "+money(c)).join("\n"))}>
        <Icon name="chat"/>带入临时聊天</button>
    </div>{totals.categories.map(([label,cents])=><div className="spend" key={label}><span>{label}</span>
      <progress value={cents} max={totals.expense}/><b>{money(cents)}</b></div>)}</section>}
    <div className="personal-bar"><h2>收支明细</h2><Search label="搜索分类、账户或备注" value={query} change={search}/></div>
    {!loading&&!visible.length&&<div className="personal-empty"><Icon name="wallet"/><h3>{query?"没有匹配的记录":"本月还没有记录"}</h3>
      <p>可手动记账，或导入 UTF-8 CSV。列顺序为日期、账户、分类、备注、金额。支出填负数。</p></div>}
    {visible.map(e=><button className="personal-row" key={e.id} onClick={()=>start(e)}>
      <Icon name="wallet"/><span><b>{e.category}</b><small>{e.date} · {e.account}{e.memo?" · "+e.memo:""}</small></span>
      <strong className={e.cents>0?"credit":""}>{money(e.cents)}</strong></button>)}
    {edit&&<Modal className="personal-dialog" title={edit.id?"编辑记录":"记一笔"} busy={loading} onClose={()=>open(undefined)}>
      <form onSubmit={e=>{e.preventDefault();void record();}}>
        <div className="personal-bar">{["支出","收入"].map((label,index)=>
          <button type="button" key={label} aria-pressed={expense===(index===0)} onClick={()=>direction(!index)}>{label}</button>)}</div>
        <div className="personal-fields">
          <label>金额（元）<input autoFocus inputMode="decimal" required placeholder="0.00" value={amount} onChange={e=>change(e.target.value)}/></label>
          <label>日期<input type="date" required value={edit.date} onChange={e=>open({...edit,date:e.target.value})}/></label>
          <label>账户<input required list="accounts" maxLength={60} value={edit.account} onChange={e=>open({...edit,account:e.target.value})}/></label>
          <datalist id="accounts">{accounts.map(a=><option key={a}>{a}</option>)}</datalist>
          <label>分类<input required maxLength={60} placeholder={expense?"例如，餐饮":"例如，工资"} value={edit.category} onChange={e=>open({...edit,category:e.target.value})}/></label>
        </div>
        <label>备注<input maxLength={240} value={edit.memo} onChange={e=>open({...edit,memo:e.target.value})}/></label>
        {fail}<footer>{edit.id&&<button type="button" className="danger" onClick={async()=>{
          if(confirm("确认删除这条记录？")&&await save({...data,entries:data.entries.filter(e=>e.id!==edit.id)})){open(undefined);filter("");}
        }}>删除记录</button>}<button type="button" onClick={()=>open(undefined)}>取消</button>
          <button disabled={loading||!edit.account.trim()||!edit.category.trim()} className="primary">保存记录</button></footer>
      </form>
    </Modal>}
    {budget!==undefined&&<Modal className="personal-dialog" title="设置预算" onClose={()=>setBudget(undefined)}>
      <label>每月支出上限（元）<input autoFocus inputMode="decimal" value={budget} placeholder="0 表示不限制" onChange={e=>setBudget(e.target.value)}/></label>
      {fail}<footer><button className="primary" disabled={loading} onClick={async()=>{
        try{if(await save({...data,budgets:{...data.budgets,[month]:parseMoney(budget)}}))setBudget(undefined);}
        catch(e){warn(explain(e));}
      }}>保存预算</button></footer></Modal>}
    {batch&&<Modal className="personal-dialog" title="确认导入" onClose={()=>preview(undefined)}>
      <p>本次将追加 {batch.length} 条记录，已有记录不受影响。请勿重复导入同一账单。</p>
      {batch.slice(0,5).map(e=><p key={e.id}>{e.date} · {e.category} · {money(e.cents)}</p>)}
      {fail}<footer><button onClick={()=>preview(undefined)}>取消</button><button className="primary" disabled={loading}
        onClick={async()=>{if(await save({...data,entries:[...batch,...data.entries]})){period(batch[0].date.slice(0,7));filter("");search("");preview(undefined);}}}>确认导入</button></footer></Modal>}
  </div>;
}
