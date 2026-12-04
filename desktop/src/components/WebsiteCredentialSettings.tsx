import {useEffect,useState} from "react";
type Credential={id:string;revision:number;name:string;origin:string;kind:string;lastUsedAt?:number;reuseSession?:boolean;sessionAvailable?:boolean};
const empty={name:"",origin:"",kind:"password"};
const initialForm={page:"",username:"",password:"",submit:"",success:""};
const labels={page:"登录页路径",username:"用户名元素",password:"密码元素",submit:"登录按钮",success:"登录成功标记"};

export function WebsiteCredentialSettings(){
  const [entries,setEntries]=useState<Credential[]>([]);
  const [editing,setEditing]=useState<Partial<Credential>>(empty);
  const [username,setUsername]=useState("");
  const [secret,setSecret]=useState("");
  const [target,setTarget]=useState<Credential>();
  const [form,setForm]=useState(initialForm);
  const [busy,setBusy]=useState(false);
  const [testing,setTesting]=useState(false);
  const [error,setError]=useState("");
  const [result,setResult]=useState("");
  const request=window.localAgent.websiteCredential;
  function refresh(){return request("list").then(reply=>setEntries(reply.entries as Credential[]));}
  useEffect(()=>{void refresh().catch(error=>setError(String(error)));},[]);
  async function action(work:()=>Promise<void>){
    setBusy(true);setError("");setResult("");
    try{await work();await refresh();}
    catch(error){setError(error instanceof Error?error.message:"网站凭据操作失败");}
    finally{setBusy(false);}
  }
  function edit(value:Partial<Credential>){
    setEditing(value);setUsername("");setSecret("");setTarget(undefined);
  }
  return <section className="settings-section">
    <h2>网站凭据管理</h2>
    <p>凭据由当前系统账户保护。编辑已有条目时，留空可保留已保存的认证内容。</p>
    {error&&<p role="alert">{error}</p>}{result&&<p role="status">{result}</p>}
    <fieldset disabled={busy}>
      <legend>{editing.id?"编辑凭据":"添加凭据"}</legend>
      <div className="model-settings-grid">
        <label>凭据名称<input value={editing.name} onChange={event=>setEditing({...editing,name:event.target.value})}/></label>
        <label>站点 Origin<input placeholder="https://example.com" value={editing.origin}
          onChange={event=>setEditing({...editing,origin:event.target.value})}/></label>
        <label>认证类型<select value={editing.kind} onChange={event=>setEditing({...editing,kind:event.target.value})}>
          <option value="password">用户名与密码</option><option value="app_password">应用专用密码</option><option value="token">API Token</option>
        </select></label>
        {editing.kind!=="token"&&<label>网站用户名<input autoComplete="off" value={username} onChange={event=>setUsername(event.target.value)}/></label>}
        <label>{editing.kind==="token"?"网站 Token":"网站密码"}<input type="password" autoComplete="new-password" value={secret}
          onChange={event=>setSecret(event.target.value)}/></label>
        {editing.kind!=="token"&&<label><input type="checkbox" checked={editing.reuseSession??false}
          onChange={event=>setEditing({...editing,reuseSession:event.target.checked})}/>复用受保护登录会话</label>}
      </div>
      <button type="button" disabled={!editing.name||!editing.origin||(!editing.id&&!secret)}
        onClick={()=>void action(async()=>{
          try{
            await request("save",{value:{...editing,username:username||undefined,secret:secret||undefined}});
            edit(empty);setResult("凭据已保存");
          }finally{setUsername("");setSecret("");}
        })}>保存凭据</button>
      {editing.id&&<button type="button" onClick={()=>edit(empty)}>新建凭据</button>}
    </fieldset>
    {entries.map(entry=><article key={entry.id} className="scheduler-item">
      <strong>{entry.name}</strong><p>{entry.origin} · {entry.kind==="token"?"API Token":"密码凭据"}</p>
      {entry.lastUsedAt&&<p>最近尝试 {new Date(entry.lastUsedAt).toLocaleString()}</p>}
      <div className="scheduler-row">
        <button type="button" disabled={busy} onClick={()=>edit(entry)}>编辑凭据</button>
        {entry.sessionAvailable&&<button type="button" disabled={busy} onClick={()=>void action(async()=>{
          await request("clear_session",{id:entry.id,revision:entry.revision});setResult("已清除保存的登录会话");
        })}>清除登录会话</button>}
        {entry.kind!=="token"&&<button type="button" disabled={busy} onClick={()=>{setTarget(entry);setForm(initialForm);}}>配置测试登录</button>}
        <button type="button" disabled={busy} onClick={()=>void action(async()=>{
          await request("remove",{id:entry.id,revision:entry.revision});if(editing.id===entry.id)edit(empty);
        })}>删除并撤销</button>
      </div>
    </article>)}
    {target&&<fieldset disabled={busy}>
      <legend>测试登录 · {target.name}</legend>
      {Object.entries(labels).map(([key,label])=><label key={key}>{label}<input value={form[key as keyof typeof form]}
        onChange={event=>setForm({...form,[key]:event.target.value})}/></label>)}
      <button type="button" disabled={Object.values(form).some(value=>!value.trim())} onClick={()=>void action(async()=>{
        setTesting(true);
        try {const outcome=await request("test",{id:target.id,revision:target.revision,form});
          if(outcome.authenticated)setResult("通过实际页面标记确认登录成功");
        }finally{setTesting(false);}
      })}>测试登录</button>
    </fieldset>}
    {testing&&<button type="button" onClick={()=>void request("cancel")}>取消登录测试</button>}
  </section>;
}
