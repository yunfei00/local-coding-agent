import {useEffect, useState} from "react";
import type {VisionSendMode} from "../../electron/visionInput";

export function VisionSettings() {
  const [mode,setMode]=useState<VisionSendMode>("allow");
  const [origins,setOrigins]=useState("");
  const [ready,setReady]=useState(false);
  const [saving,setSaving]=useState(false);
  const [status,setStatus]=useState("");
  useEffect(()=>{
    let current=true;
    void window.localAgent.getVisionSettings().then(value=>{
      if(!current) return;
      setMode(value.mode);
      setOrigins(value.trustedOrigins.join("\n"));
      setReady(true);
    }).catch(error=>{if(current)setStatus(String(error));});
    return ()=>{current=false;};
  },[]);
  const save=async()=>{
    setSaving(true);
    try{
      const value=await window.localAgent.saveVisionSettings({mode,trustedOrigins:origins.split(/\r?\n/).map(s=>s.trim()).filter(Boolean)});
      setOrigins(value.trustedOrigins.join("\n"));
      setStatus("图片发送策略已保存");
    }catch(error){setStatus(String(error));}
    finally{setSaving(false);}
  };
  return <section className="settings-field">
    <h3>图片发送</h3>
    <p className="settings-hint">主动发送时，图片会交给当前选择的视觉模型。后台任务不能上传聊天图片。</p>
    <label>发送策略<select value={mode} disabled={!ready||saving} onChange={event=>setMode(event.target.value as VisionSendMode)}>
      <option value="allow">默认允许</option><option value="trusted">仅自动允许已信任的模型连接</option><option value="ask">每次询问</option>
    </select></label>
    {mode==="trusted"&&<label>受信任的模型站点，每行一个 HTTP(S) 地址
      <textarea rows={3} value={origins} disabled={!ready||saving} onChange={event=>setOrigins(event.target.value)}/>
    </label>}
    <button type="button" disabled={!ready||saving} onClick={()=>void save()}>保存图片发送策略</button>
    {status&&<p role="status">{status}</p>}
  </section>;
}
