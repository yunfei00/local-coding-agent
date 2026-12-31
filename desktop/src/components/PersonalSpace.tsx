import {useEffect,useRef,useState} from "react";
import type {PluginInfo} from "../../electron/pluginLibrary";
import {Icon} from "./Icon";
import {Modal} from "./Modal";
import {GitHubConnection,OnlineMarket} from "./PluginMarket";
import {Search} from "./Management";
import {download,emptySpace,useVault,type DocumentItem} from "../lib/personal";
import {explain} from "./PersonalChat";

const textFile=/\.(txt|md|csv|json|log|ts|tsx|js|py|yaml|yml)$/i;
const binaryFile=/\.(pdf|docx|xlsx|pptx|png|jpe?g|webp)$/i;

export function PersonalSpace({ask}:{ask:(value:string)=>void}){
  const {data,save,loading,error,warn}=useVault("space",emptySpace);
  const [folder,filter]=useState("");
  const [query,search]=useState("");
  const [draft,open]=useState<DocumentItem>();
  const picker=useRef<HTMLInputElement>(null);
  const [reading,read]=useState(false);
  const folders=[...new Set(data.map(d=>d.folder))];
  const visible=data.filter(d=>(!folder||d.folder===folder)&&
    (d.title+" "+d.folder+" "+(d.file?"":d.content)).toLowerCase().includes(query.toLowerCase()));
  const begin=(item:DocumentItem)=>{warn("");open(item);};
  function preview(item:DocumentItem){
    if(item.file)return "原文件 · "+Math.ceil(item.content.length*0.75/1024)+" KiB";
    return item.content.trim().slice(0,160)||"空白笔记";
  }
  async function importFiles(files:File[]){
    if(!files.length)return;
    read(true);
    try{
      if(files.length>30||files.reduce((total,f)=>total+f.size,0)>4*1024*1024)throw new Error("单次最多 30 个文件，合计 4 MiB。");
      const items=await Promise.all(files.map(async(file):Promise<DocumentItem>=>{
        const binary=binaryFile.test(file.name);
        if(!binary&&!textFile.test(file.name))throw new Error("不支持此文件类型："+file.name);
        const content=binary?await new Promise<string>((resolve,reject)=>{
          const reader=new FileReader();
          reader.onload=()=>resolve(String(reader.result).split(",")[1]);
          reader.onerror=()=>reject(new Error("无法读取文件"));reader.readAsDataURL(file);
        }):new TextDecoder("utf-8",{fatal:true}).decode(await file.arrayBuffer());
        return {id:crypto.randomUUID(),created:Date.now(),title:file.name,folder:folder||"导入文件",content,file:binary};
      }));
      if(await save([...items,...data]))search("");
    }catch(e){warn(explain(e));}finally{read(false);}
  }
  function exportItem(doc:DocumentItem){
    if(doc.file)download(new Blob([Uint8Array.from(atob(doc.content),v=>v.charCodeAt(0))]),doc.title);
    else download(new Blob([doc.content],{type:"text/plain;charset=utf-8"}),textFile.test(doc.title)?doc.title:doc.title+".md");
  }
  return <div className="personal-content">
    <header><div><h1>资料空间</h1><p>集中保存文件、笔记和聊天收藏。内容保存在本机。</p></div>
      <button disabled={loading||reading} onClick={()=>picker.current?.click()}><Icon name="import"/>导入文件</button>
      <button className="primary" disabled={loading||reading} onClick={()=>begin({id:"",title:"",folder:folder||"我的笔记",content:"",created:Date.now()})}><Icon name="plus"/>新建笔记</button>
    </header>
    <input hidden type="file" multiple ref={picker} accept=".md,.txt,.csv,.json,.log,.ts,.tsx,.js,.py,.yaml,.yml,.pdf,.docx,.xlsx,.pptx,.png,.jpg,.jpeg,.webp"
      onChange={e=>{void importFiles(Array.from(e.target.files??[]));e.target.value="";}}/>
    <div className="personal-bar"><Search label="搜索标题、分类或正文" value={query} change={search}/>
      <select aria-label="筛选资料分类" value={folder} onChange={e=>filter(e.target.value)}>
        <option value="">全部分类</option>{folders.map(name=><option key={name}>{name}</option>)}
      </select>
    </div>
    {!draft&&error&&<p role="alert">{error}</p>}
    {!loading&&!visible.length?<div className="personal-empty"><Icon name="library"/><h3>{data.length?"没有匹配的资料":"从第一份资料开始"}</h3>
      <p>可以新建笔记，也可以导入文档或图片。文本资料可带入临时聊天，发送前可以修改。</p></div>:
      <div className="space-grid">{visible.map(d=><button key={d.id} className="space-card" onClick={()=>begin(d)}>
        <Icon name={d.file?"folder":"book"}/><strong>{d.title}</strong><span>{preview(d)}</span>
        <small>{d.folder} · {new Date(d.created).toLocaleDateString()}</small>
      </button>)}</div>}
    <p className="personal-help">仅在你点击发送后，所选文本才会发给当前模型。PDF、Office 文档及图片保留原件，支持下载。空间上限 6 MiB，包含编码开销。</p>
    {draft&&<Modal className="personal-dialog document-editor" title={draft.id?"查看与编辑":"新建笔记"} busy={loading} onClose={()=>open(undefined)}>
      <div className="personal-fields">
        <label>标题<input autoFocus disabled={draft.file} maxLength={240} value={draft.title} onChange={e=>open({...draft,title:e.target.value})}/></label>
        <label>分类<input list="document-folders" maxLength={50} value={draft.folder} onChange={e=>open({...draft,folder:e.target.value})}/></label>
        <datalist id="document-folders">{folders.map(f=><option key={f}>{f}</option>)}</datalist>
      </div>
      {draft.file?<p>{preview(draft)} · 下载后可在本机打开。</p>:<label>正文<textarea rows={12} value={draft.content} onChange={e=>open({...draft,content:e.target.value})}/></label>}
      {error&&<p role="alert">{error}</p>}
      <footer>
        {draft.id&&<button className="danger" onClick={async()=>{
          if(confirm("从资料空间删除此副本？原文件不受影响。")&&await save(data.filter(d=>d.id!==draft.id))){open(undefined);filter("");}
        }}>删除</button>}
        {draft.id&&<button onClick={()=>exportItem(draft)}>下载</button>}
        {!draft.file&&<button disabled={!draft.content.trim()||new TextEncoder().encode(draft.content).length>64000}
          title="最多带入 64 KB 文本。请先保存需要保留的修改。" onClick={()=>{
            if(draft.id&&data.find(d=>d.id===draft.id)===draft||confirm("本次只复制到聊天草稿，未保存的修改不会写入资料空间。继续？"))
              ask("参考资料《"+draft.title+"》\n"+draft.content+"\n\n我的问题：");
          }}><Icon name="chat"/>带入临时聊天</button>}
        <button className="primary" disabled={loading||!draft.title.trim()||!draft.folder.trim()} onClick={async()=>{
          const entry={...draft,title:draft.title.trim(),folder:draft.folder.trim(),id:draft.id||crypto.randomUUID()};
          if(await save([entry,...data.filter(d=>d.id!==draft.id)])){open(undefined);filter("");search("");}
        }}>保存资料</button>
      </footer>
    </Modal>}
  </div>;
}

export function Plugins({mcp}:{mcp:()=>void}){
  const [items,set]=useState<PluginInfo[]>([]);
  const [query,search]=useState("");
  const [tab,show]=useState<"local"|"installed"|"market">("local");
  const [repo,choose]=useState("");
  const mine=tab==="installed";
  const [busy,wait]=useState(true);
  const [error,warn]=useState("");
  async function act(action:Parameters<typeof window.localAgent.plugins>[0],name?:string){
    if(action==="remove"&&!confirm("确认卸载插件？只会移除应用中的副本。"))return;
    wait(true);warn("");
    try{set(await window.localAgent.plugins(action,name));}
    catch(e){warn(explain(e));}
    finally{wait(false);}
  }
  useEffect(()=>{void act("list");},[]);
  const rows=items.filter(p=>(!mine||p.installed)&&[p.name,p.title,p.description,...p.skills].join(" ").toLowerCase().includes(query.toLowerCase()));
  return <div className="personal-content">
    <header><div><h1>插件</h1><p>为工程聊天添加技能，安装后单独启用。</p></div>
      <GitHubConnection choose={value=>{choose(value);show("market");}}/>
      <button onClick={mcp}>管理 MCP 服务</button>
      <button className="primary" disabled={busy} onClick={()=>void act("import")}><Icon name="import"/>导入本地插件</button>
    </header>
    <div className="personal-bar">
      <button aria-pressed={tab==="local"} onClick={()=>show("local")}>本地插件</button>
      <button aria-pressed={tab==="market"} onClick={()=>show("market")}>插件市场</button>
      <button aria-pressed={mine} onClick={()=>show("installed")}>已安装 · {items.filter(i=>i.installed).length}</button>
      {tab!=="market"&&<Search label="搜索插件或技能" value={query} change={search}/>}
    </div>
    {error&&<p role="alert">{error}</p>}
    {tab==="market"?<OnlineMarket key={repo} source={repo} items={items} installed={value=>{set(value);search("");}}/>:<>
    {!rows.length&&!busy&&<div className="personal-empty"><Icon name="plugin"/><h3>{query?"没有匹配的插件":"还没有安装插件"}</h3></div>}
    <div className="space-grid">{rows.map(p=><article className="space-card" key={p.name}>
      <div className="personal-bar"><Icon name="plugin"/><strong>{p.title}</strong><small>{p.version}</small></div>
      {p.origin&&<small title={p.origin}>{p.origin.split("@")[0]} · {p.origin.split("@")[1]?.slice(0,12)}</small>}
      <p>{p.description||p.name}</p><details><summary>包含 {p.skills.length} 个技能</summary>{p.skills.map(name=><p key={name}>{name}</p>)}</details>
      <footer>{p.installed?<><small>{p.enabled?"已启用":"已停用"}</small>
        {!p.enabled&&<button disabled={busy} onClick={()=>void act("remove",p.name)}>卸载</button>}
        <button disabled={busy} onClick={()=>void act(p.enabled?"disable":"enable",p.name)}>{p.enabled?"停用":"启用插件"}</button></>:
          <button disabled={busy} onClick={()=>void act("install",p.name)}><Icon name="plus"/>安装</button>}</footer>
    </article>)}</div>
    <p className="personal-help">支持带有 .codex-plugin/plugin.json 或 plugin.json 和 skills/ 目录的本地插件。仅加载技能，不自动启用脚本钩子、账号或外部服务。</p>
    </>}
  </div>;
}
