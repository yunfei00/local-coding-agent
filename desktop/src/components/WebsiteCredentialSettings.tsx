import {useEffect,useState} from "react";
import {Icon} from "./Icon";
import {Feedback,ManagementDialog,Mark,Search} from "./Management";

const kinds={password:"用户名与密码",app_password:"应用专用密码",token:"访问令牌"};
type Credential={id:string;revision:number;name:string;origin:string;kind:keyof typeof kinds;lastUsedAt?:number;reuseSession?:boolean;sessionAvailable?:boolean};
type Panel={mode:"edit";entry?:Credential}|{mode:"test"|"remove"|"clear_session";entry:Credential};
const empty={name:"",origin:"",kind:"password" as const,reuseSession:false};
const initialForm={page:"",username:"",password:"",submit:"",success:""};
const labels={page:"登录页路径",username:"用户名元素",password:"密码元素",submit:"登录按钮",success:"登录成功标记"};
const hints={page:"/login",username:"#username",password:"#password",submit:"button[type=submit]",success:".user-profile"};

export function WebsiteCredentialSettings(){
  const [entries,setEntries]=useState<Credential[]>([]);
  const [loading,setLoading]=useState(true);
  const [query,setQuery]=useState("");
  const [kind,setKind]=useState("");
  const [panel,setPanel]=useState<Panel>();
  const [editing,setEditing]=useState<Pick<Credential,"name"|"origin"|"kind"|"reuseSession">>(empty);
  const [username,setUsername]=useState("");
  const [secret,setSecret]=useState("");
  const [form,setForm]=useState(initialForm);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const [result,setResult]=useState("");
  const request=window.localAgent.websiteCredential;
  async function refresh(){
    const reply=await request("list");
    setEntries(reply.entries as Credential[]);
  }
  useEffect(()=>{void refresh().catch(error=>setError(String(error))).finally(()=>setLoading(false));},[]);
  function open(next?:Panel){
    setPanel(next);setEditing(next?.entry??empty);setUsername("");setSecret("");setForm(initialForm);
    setError("");setResult("");
  }
  async function action(work:()=>Promise<string>){
    setBusy(true);setError("");setResult("");
    try{
      const message=await work();
      open();setResult(message);
      await refresh();
    }catch(error){setError(error instanceof Error?error.message:"网站凭据操作失败");}
    finally{setBusy(false);}
  }
  const visible=entries.filter(item=>(!kind||item.kind===kind)&&
    (item.name+" "+item.origin).toLowerCase().includes(query.trim().toLowerCase()));
  const original=panel?.entry;
  const replace=!original||editing.origin.trim()!==original.origin||editing.kind!==original.kind;
  const isToken=editing.kind==="token";
  const cancel=<button disabled={busy} onClick={()=>open()}>取消</button>;
  const dialog={busy,error,onClose:()=>open()};
  return <section className="settings-section management">
    <header className="mg-header">
      <div><h2>凭据管理</h2><p>管理网站工作流使用的账号、密码和访问令牌。</p></div>
      <button className="mg-primary" disabled={busy||loading} onClick={()=>open({mode:"edit"})}><Icon name="plus"/>添加凭据</button>
    </header>
    <div className="mg-toolbar">
      <Search label="搜索名称或站点" value={query} change={setQuery}/>
      <select aria-label="筛选认证类型" value={kind} onChange={event=>setKind(event.target.value)}>
        <option value="">全部类型</option>
        {Object.entries(kinds).map(([key,title])=><option key={key} value={key}>{title}</option>)}
      </select>
      <button className="mg-icon" title="刷新凭据" aria-label="刷新凭据" disabled={busy||loading}
        onClick={()=>void action(async()=>"")}><Icon name="refresh"/></button>
    </div>
    {!panel&&<Feedback error={error} message={result}/>}
    {loading?<p role="status">正在读取凭据…</p>:visible.length?
      <div className="mg-list">
        {visible.map(entry=><article key={entry.id} className="mg-row mg-credential">
          <Mark icon={entry.kind==="token"?"key":"shield"} tone={entry.kind==="token"?"purple":"green"}/>
          <div className="mg-info">
            <strong>{entry.name}</strong>
            <p>{entry.origin}</p>
            {entry.lastUsedAt&&<small>最近尝试 {new Date(entry.lastUsedAt).toLocaleString()}</small>}
          </div>
          <div className="mg-auth">{kinds[entry.kind]}
            {entry.reuseSession&&<small>{entry.sessionAvailable?"会话可复用":"尚无有效会话"}</small>}
          </div>
          <div className="mg-buttons">
            {entry.kind!=="token"&&<button aria-label="配置测试登录" disabled={busy} onClick={()=>open({mode:"test",entry})}>测试登录</button>}
            <button aria-label="编辑凭据" disabled={busy} onClick={()=>open({mode:"edit",entry})}>编辑</button>
            <button className="mg-icon mg-quiet" title="删除并撤销" aria-label={"删除并撤销 "+entry.name} disabled={busy}
              onClick={()=>open({mode:"remove",entry})}><Icon name="trash"/></button>
          </div>
        </article>)}
      </div>:
      <div className="mg-empty">
        <Mark icon={entries.length?"search":"key"}/>
        <h3>{entries.length?"没有匹配的凭据":"还没有网站凭据"}</h3>
        {entries.length?<button onClick={()=>{setKind("");setQuery("");}}>清除筛选</button>:
          <p>添加后，可在任务中心按名称选择凭据，无需将密码写进技能。</p>}
      </div>}
    <div className="mg-note"><Icon name="shield"/>凭据由当前系统账户保护，列表中不显示用户名、密码或令牌。</div>
    {panel?.mode==="edit"&&<ManagementDialog {...dialog} title={original?"编辑凭据":"添加凭据"} footer={<>
      {original?.sessionAvailable&&<button className="mg-danger mg-left" disabled={busy}
        onClick={()=>open({mode:"clear_session",entry:original})}>清除登录会话</button>}
      {cancel}
      <button className="mg-primary" disabled={busy||!editing.name.trim()||!editing.origin.trim()||(replace&&(!secret||(!isToken&&!username.trim())))}
        onClick={()=>void action(async()=>{
          try{
            await request("save",{value:{...editing,origin:editing.origin.trim(),reuseSession:!isToken&&editing.reuseSession,
              username:isToken?"":username||undefined,secret:secret||undefined}});
            setQuery("");setKind("");return "凭据已保存";
          }finally{setUsername("");setSecret("");}
        })}>保存凭据</button>
    </>}>
      <fieldset disabled={busy} className="mg-fields">
        <label>凭据名称<input autoFocus maxLength={120} placeholder="例如，内部发布站" value={editing.name}
          onChange={event=>setEditing({...editing,name:event.target.value})}/></label>
        <label>站点地址<input placeholder="https://example.com" value={editing.origin}
          onChange={event=>setEditing({...editing,origin:event.target.value})}/></label>
        <label className="mg-full">认证类型<select value={editing.kind} onChange={event=>{
          setEditing({...editing,kind:event.target.value as Credential["kind"]});setSecret("");setUsername("");
        }}>{Object.entries(kinds).map(([key,title])=><option key={key} value={key}>{title}</option>)}</select></label>
        {original&&<p className="mg-full">{replace?"站点或认证类型已改变，请重新输入认证信息。":"留空将保留已保存的认证信息。保存后，关联任务可能需要重新授权。"}{original.sessionAvailable&&"保存会清除原有登录会话。"}</p>}
        {!isToken&&<label>网站用户名<input autoComplete="off" value={username} placeholder={replace?"输入用户名":"留空保留原值"}
          onChange={event=>setUsername(event.target.value)}/></label>}
        <label className={isToken?"mg-full":""}>{isToken?"网站令牌":"网站密码"}<input type="password" autoComplete="new-password"
          placeholder={replace?(isToken?"输入令牌":"输入密码"):"留空保留原值"} value={secret} onChange={event=>setSecret(event.target.value)}/></label>
        {!isToken&&<label className="mg-check mg-full"><input type="checkbox" checked={editing.reuseSession??false}
          onChange={event=>setEditing({...editing,reuseSession:event.target.checked})}/>复用受保护登录会话</label>}
      </fieldset>
    </ManagementDialog>}
    {panel?.mode==="test"&&<ManagementDialog {...dialog} title="测试登录" footer={busy?
      <button onClick={()=>void request("cancel").catch(()=>setError("取消请求失败"))}>取消登录测试</button>:<>
      {cancel}<button className="mg-primary" disabled={Object.values(form).some(value=>!value.trim())} onClick={()=>void action(async()=>{
        const {id,revision}=panel.entry;
        const outcome=await request("test",{id,revision,form});
        return outcome.authenticated?"通过实际页面标记确认登录成功":"已取消登录测试";
      })}>测试登录</button></>}>
      <strong>{panel.entry.name} · {panel.entry.origin}</strong>
      <p>填写同源登录路径和页面元素的 CSS 选择器。确认后将实际提交登录表单。</p>
      <fieldset disabled={busy} className="mg-fields">
        {(Object.keys(labels) as (keyof typeof form)[]).map(key=><label className={key==="page"?"mg-full":""} key={key}>{labels[key]}
          <input value={form[key]} placeholder={hints[key]} onChange={event=>setForm({...form,[key]:event.target.value})}/></label>)}
      </fieldset>
      {busy&&<p role="status">正在验证登录结果…</p>}
    </ManagementDialog>}
    {panel&&(panel.mode==="remove"||panel.mode==="clear_session")&&<ManagementDialog {...dialog}
      title={panel.mode==="remove"?"删除并撤销凭据？":"清除登录会话？"} footer={<>{cancel}
        <button disabled={busy} className="mg-danger" onClick={()=>void action(async()=>{
          const {id,revision}=panel.entry;
          await request(panel.mode,{id,revision});
          return panel.mode==="remove"?"凭据已删除":"已清除保存的登录会话";
        })}>{panel.mode==="remove"?"删除并撤销":"确认清除"}</button></>}>
      <strong>{panel.entry.name} · {panel.entry.origin}</strong>
      <p>{panel.mode==="remove"?"将删除本地凭据和保存的会话，关联任务将无法使用此凭据。此操作无法撤销。":"将保留账号和密码，下次运行时需要重新登录。"}</p>
    </ManagementDialog>}
  </section>;
}
