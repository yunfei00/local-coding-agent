import {useEffect,useState} from "react";
import type {ExecutionSettings as Policy,OnlineExecutionScope} from "../../electron/executionSettings";

export function ExecutionSettings(){
  const [value,setValue]=useState<Policy>();
  const [notice,setNotice]=useState("");
  const [saving,setSaving]=useState(false);
  const [approvals,setApprovals]=useState<Awaited<ReturnType<typeof window.localAgent.getOnlineExecutionApprovals>>>();
  const [profileId,setProfileId]=useState("");
  useEffect(()=>{
    void window.localAgent.getExecutionSettings().then(setValue).catch(error=>setNotice(String(error)));
  },[]);
  useEffect(()=>{
    if(value?.mode==="unlimited-online")void window.localAgent.getOnlineExecutionApprovals()
      .then(setApprovals).catch(error=>setNotice(String(error)));
  },[value?.mode]);
  const profile=approvals?.profiles.find(item=>item.id===profileId);
  return <section className="pref-group execution-settings">
    <h3>智能体执行策略</h3>
    {value&&<form onSubmit={event=>{
      event.preventDefault();setSaving(true);setNotice("");
      void window.localAgent.saveExecutionSettings(value).then(saved=>{setValue(saved);setNotice("执行策略已保存");})
        .catch(error=>setNotice(String(error))).finally(()=>setSaving(false));
    }}>
      <label>累计执行预算<select aria-label="累计执行预算" value={value.mode} onChange={event=>setValue({...value,mode:event.target.value as Policy["mode"]})}>
        <option value="unlimited">默认执行策略</option>
        <option value="unlimited-online">无限制执行（仅限明确授权的在线范围）</option>
        <option value="custom">使用自定义预算</option>
      </select></label>
      {value.mode==="custom"
        ? <p>按保存的预算限制请求次数、累计 Token、费用和任务时间。</p>
        : <p>手动发起的在线聊天和任务只统计累计 Token。请求次数、任务时间、已配置的费用上限和服务商限制继续生效。后台任务使用原有预算。</p>}
      <details><summary>高级等待设置</summary>
        <label>本地模型首次有效响应（秒）<input type="number" min={5} max={3600} required value={value.firstResponseSeconds}
          onChange={event=>setValue({...value,firstResponseSeconds:event.target.valueAsNumber})}/></label>
        <label>本地模型流式空闲（秒）<input type="number" min={5} max={1800} required value={value.idleSeconds}
          onChange={event=>setValue({...value,idleSeconds:event.target.valueAsNumber})}/></label>
      </details>
      <button type="submit" disabled={saving}>保存执行策略</button>
    </form>}
    {value?.mode==="unlimited-online"&&approvals&&<fieldset disabled={saving}>
      <legend>在线不限额授权</legend>
      {approvals.project?<p>当前工程 {approvals.project}</p>:<p>打开工程后可管理对应授权。</p>}
      <label>在线模型<select aria-label="在线模型" value={profileId} onChange={event=>setProfileId(event.currentTarget.value)}>
        <option value="">选择已启用的在线模型</option>
        {approvals.profiles.map(item=><option key={item.id} value={item.id}>{item.label}</option>)}
      </select></label>
      {profile&&(["foreground","website","draft"] as const).map((scope,index)=><label key={scope}>
        <input type="checkbox" checked={profile.scopes.includes(scope)} onChange={event=>{
          const approve=event.currentTarget.checked;
          setSaving(true);setNotice("");
          void window.localAgent.setOnlineExecutionApproval(profile.id,scope as OnlineExecutionScope,approve)
            .then(()=>window.localAgent.getOnlineExecutionApprovals()).then(setApprovals)
            .catch(error=>setNotice(String(error))).finally(()=>setSaving(false));
        }}/>
        {["聊天与自主任务","网站工作流","生成任务或技能草稿"][index]}
      </label>)}
    </fieldset>}
    {notice&&<p role="status">{notice}</p>}
  </section>;
}
