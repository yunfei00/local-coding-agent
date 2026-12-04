import {useEffect,useState} from "react";
import type {ExecutionSettings as Policy} from "../../electron/executionSettings";

export function ExecutionSettings(){
  const [value,setValue]=useState<Policy>();
  const [notice,setNotice]=useState("");
  const [saving,setSaving]=useState(false);
  useEffect(()=>{
    void window.localAgent.getExecutionSettings().then(setValue).catch(error=>setNotice(String(error)));
  },[]);
  return <section className="settings-section">
    <h2>Agent 执行策略</h2>
    {value&&<form onSubmit={event=>{
      event.preventDefault();setSaving(true);setNotice("");
      void window.localAgent.saveExecutionSettings(value).then(saved=>{setValue(saved);setNotice("执行策略已保存");})
        .catch(error=>setNotice(String(error))).finally(()=>setSaving(false));
    }}>
      <label>累计执行预算<select value={value.mode} onChange={event=>setValue({...value,mode:event.target.value as Policy["mode"]})}>
        <option value="unlimited">本地无限制，在线保留预算（默认）</option>
        <option value="custom">使用自定义预算</option>
      </select></label>
      <details><summary>高级等待设置</summary>
        <label>本地模型首次有效响应（秒）<input type="number" min={5} max={3600} required value={value.firstResponseSeconds}
          onChange={event=>setValue({...value,firstResponseSeconds:event.target.valueAsNumber})}/></label>
        <label>本地模型流式空闲（秒）<input type="number" min={5} max={1800} required value={value.idleSeconds}
          onChange={event=>setValue({...value,idleSeconds:event.target.valueAsNumber})}/></label>
      </details>
      <button type="submit" disabled={saving}>保存执行策略</button>
    </form>}
    {notice&&<p role="status">{notice}</p>}
  </section>;
}
