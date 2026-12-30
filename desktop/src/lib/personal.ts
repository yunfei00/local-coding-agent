import {useEffect,useRef,useState} from "react";
import {explain} from "../components/PersonalChat";

export type Entry={id:string;date:string;account:string;category:string;memo:string;cents:number};
export type Ledger={entries:Entry[];budgets:Record<string,number>};
export type DocumentItem={id:string;title:string;folder:string;content:string;created:number;file?:boolean};
export const emptyLedger:Ledger={entries:[],budgets:{}};
export const emptySpace:DocumentItem[]=[];
export function parseMoney(input:string){
  if(!/^\d{1,9}(\.\d{1,2})?$/.test(input.trim()))throw new Error("请输入不超过两位小数的金额");
  const [int,decimal=""]=input.trim().split(".");
  return Number(int)*100+Number(decimal.padEnd(2,"0"));
}
export function dateKey(date=new Date()){
  return [date.getFullYear(),String(date.getMonth()+1).padStart(2,"0"),String(date.getDate()).padStart(2,"0")].join("-");
}
export function summarize(entries:Entry[]){
  const categories=new Map<string,number>();
  let income=0,expense=0;
  for(const entry of entries){
    if(entry.cents>0)income+=entry.cents;
    else{
      expense-=entry.cents;
      categories.set(entry.category,(categories.get(entry.category)??0)-entry.cents);
    }
    if(!Number.isSafeInteger(income)||!Number.isSafeInteger(expense))throw new Error("合计超出可计算范围");
  }
  return {income,expense,net:income-expense,categories:[...categories].sort((a,b)=>b[1]-a[1])};
}
export function download(blob:Blob,name:string){
  const url=URL.createObjectURL(blob);
  const a=document.createElement("a");a.href=url;a.download=name;a.click();
  setTimeout(()=>URL.revokeObjectURL(url),30000);
}
const fields=["日期","账户","分类","备注","金额"];
export function ledgerCSV(entries:Entry[]){
  const cell=(s:string)=>'"'+(/^[\s]*[=+@-]/.test(s)?"'":"")+s.replaceAll('"','""')+'"';
  return [fields.join(","),...entries.map(e=>[e.date,cell(e.account),cell(e.category),cell(e.memo),(e.cents/100).toFixed(2)].join(","))].join("\r\n");
}
export function importCSV(source:string){
  const rows=source.replace(/^\uFEFF/,"").trim().split(/\r?\n/);
  if(rows.shift()!==fields.join(",")||!rows.length||rows.length>5000)throw new Error("请按模板填写 1–5000 条记录");
  return rows.map((row,i):Entry=>{
    const cells:string[]=[];
    const field=/(?:^|,)("(?:[^"]|"")*"|[^,"]*)(?=,|$)/gy;
    let offset=0;
    while(offset<row.length){
      const match=field.exec(row);
      if(!match||field.lastIndex<=offset)break;
      const raw=match[1];cells.push(raw.startsWith('"')?raw.slice(1,-1).replaceAll('""','"'):raw);
      offset=field.lastIndex;
    }
    const [date,account,category,memo,amount]=cells;
    const fail=()=>new Error("第 "+(i+2)+" 行格式无效，未导入任何记录");
    if(offset!==row.length||cells.length!==5||!/^\d{4}-\d\d-\d\d$/.test(date)||dateKey(new Date(date+"T12:00:00"))!==date||
      !account.trim()||!category.trim()||account.length>60||category.length>60||memo.length>240)throw fail();
    const cents=parseMoney(amount.replace(/^[-+]/,""))*(amount.startsWith("-")?-1:1);
    if(!cents)throw fail();
    return {id:crypto.randomUUID(),date,account,category,memo,cents};
  });
}

type Area="space"|"finance";
async function load<T>(area:Area,initial:T){
  const data=await window.localAgent.personalData(area);
  const value:T=data.content?JSON.parse(data.content):initial;
  if(area==="space"?!Array.isArray(value):!Array.isArray((value as Ledger).entries))throw new Error("数据格式错误，未覆盖原文件");
  return {revision:data.revision,value};
}
export async function saveReply(text:string){
  const {revision,value}=await load("space",emptySpace);
  const item:DocumentItem={id:crypto.randomUUID(),created:Date.now(),title:text.trim().split("\n")[0].slice(0,60)||"聊天回复",content:text,folder:"聊天收藏"};
  await window.localAgent.personalData("space",revision,JSON.stringify([item,...value]));
}
export function useVault<T>(area:Area,initial:T){
  const [data,set]=useState(initial);
  const revision=useRef<string|undefined>(undefined);
  const busy=useRef(false);
  const [loading,wait]=useState(true);
  const [error,warn]=useState("");
  useEffect(()=>{
    let alive=true;
    void load(area,initial).then(result=>{if(alive){set(result.value);revision.current=result.revision;wait(false);}})
      .catch(e=>{if(alive)warn(explain(e));});
    return ()=>{alive=false;};
  },[area,initial]);
  async function save(next:T){
    if(revision.current===undefined||busy.current)return false;
    busy.current=true;wait(true);warn("");
    try{
      const result=await window.localAgent.personalData(area,revision.current,JSON.stringify(next));
      revision.current=result.revision;set(next);
      return true;
    }catch(e){warn(explain(e));return false;}
    finally{busy.current=false;wait(false);}
  }
  return {data,save,loading,error,warn};
}
