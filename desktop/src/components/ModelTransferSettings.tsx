import {useState} from "react";
import type {ModelCatalog} from "../lib/modelCatalog";

type Preview={id:string;encrypted:boolean;connections:ModelCatalog["connections"];profiles:ModelCatalog["profiles"]};
type Request=(operation:string,payload:Record<string,unknown>)=>Promise<{payload?:Record<string,unknown>}>;

export function ModelTransferSettings({catalog,request,onImported}:{
  catalog:ModelCatalog;request:Request;onImported:(result:Record<string,unknown>)=>void;
}) {
  const [scope,setScope]=useState("all");
  const [id,setId]=useState("");
  const [includeKeys,setIncludeKeys]=useState(false);
  const [exportPassword,setExportPassword]=useState("");
  const [importPassword,setImportPassword]=useState("");
  const [mode,setMode]=useState("merge");
  const [restoreDefaults,setRestoreDefaults]=useState(false);
  const [preview,setPreview]=useState<Preview|null>(null);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const [status,setStatus]=useState("");

  async function perform(work:()=>Promise<void>){
    setBusy(true);setError("");setStatus("");
    try{await work();}
    catch(cause){setError(cause instanceof Error?cause.message:"模型配置迁移失败");}
    finally{setBusy(false);}
  }
  return <fieldset disabled={busy}>
    <legend>模型配置迁移</legend>
    <p>导出已保存的模型配置。带凭据的配置包需要独立密码。新电脑上的环回地址或局域网连接可能需要恢复网络转发。</p>
    {error&&<p role="alert">{error}</p>}
    {status&&<p role="status">{status}</p>}
    <div className="model-settings-grid">
      <label>导出范围<select value={scope} onChange={event=>{setScope(event.target.value);setId("");}}>
        <option value="all">全部</option><option value="connection">指定连接</option><option value="profile">指定模型</option>
      </select></label>
      {scope!=="all"&&<label>导出项目<select value={id} onChange={event=>setId(event.target.value)}>
        <option value="">请选择</option>
        {scope==="connection"?catalog.connections.map(item=><option key={item.connection_id} value={item.connection_id}>{item.display_name}</option>):
          catalog.profiles.map(item=><option key={item.model_profile_id} value={item.model_profile_id}>{item.display_name}</option>)}
      </select></label>}
      <label><input type="checkbox" checked={includeKeys} onChange={event=>{setIncludeKeys(event.target.checked);setExportPassword("");}}/>加密携带 API Key</label>
      {includeKeys&&<label>独立导出密码<input type="password" autoComplete="new-password" value={exportPassword}
        onChange={event=>setExportPassword(event.target.value)} /></label>}
    </div>
    <div className="scheduler-row">
      <button type="button" disabled={(scope!=="all"&&!id)||(includeKeys&&exportPassword.length<12)}
        onClick={()=>void perform(async()=>{
          try{
            const {payload}=await request("task.transfer.export",{selection:{kind:scope,id},includeKeys,password:includeKeys?exportPassword:undefined});
            if(!payload?.canceled)setStatus("配置包已保存");
          }finally{setExportPassword("");}
        })}>导出模型配置</button>
      <button type="button" onClick={()=>void perform(async()=>{
        setPreview(null);setImportPassword("");
        const {payload}=await request("task.transfer.choose",{});
        if(payload&&!payload.canceled)setPreview(payload as unknown as Preview);
      })}>选择导入文件</button>
    </div>
    {preview&&<div role="region" aria-label="模型配置导入预览">
      <ul>{preview.connections.map(item=><li key={item.connection_id}>
        <strong>{item.display_name}</strong> · {item.provider_type} · {item.base_url}
        <ul>{preview.profiles.filter(profile=>profile.connection_id===item.connection_id).map(profile=>
          <li key={profile.model_profile_id}>{profile.display_name} · {profile.model_id}</li>)}</ul>
      </li>)}</ul>
      <label>导入方式<select value={mode} onChange={event=>setMode(event.target.value)}>
        <option value="merge">合并并跳过重复</option><option value="update">更新同端点的模型参数</option><option value="copy">创建新连接</option>
      </select></label>
      <label><input type="checkbox" checked={restoreDefaults} onChange={event=>setRestoreDefaults(event.target.checked)}/>恢复包中的默认对话与视觉模型</label>
      {preview.encrypted&&<label>迁移密码<input type="password" autoComplete="off" value={importPassword}
        onChange={event=>setImportPassword(event.target.value)}/></label>}
      <button type="button" disabled={preview.encrypted&&importPassword.length<12}
        onClick={()=>void perform(async()=>{
          try{
            const {payload}=await request("task.transfer.apply",{id:preview.id,mode,restoreDefaults,password:preview.encrypted?importPassword:undefined});
            if(!payload?.catalog)throw new Error("导入未返回可用配置");
            onImported(payload);setPreview(null);
            setStatus("模型配置已导入。可在连接页面获取模型列表、测试能力或补填缺失的 API Key。");
          }finally{setImportPassword("");}
        })}>确认导入</button>
    </div>}
  </fieldset>;
}
