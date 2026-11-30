import {useEffect,useState} from "react";
type Skill={name:string;enabled:boolean};
export function SkillsSettingsSection({running}:{running:boolean}){
  const [skills,setSkills]=useState<Skill[]>([]);
  const [name,setName]=useState("");
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const [audit,setAudit]=useState("");
  async function refresh(){setSkills(await window.localAgent.listSkills());}
  useEffect(()=>{void refresh().catch(e=>setError(String(e)));},[]);
  async function act(fn:()=>Promise<unknown>){
    setBusy(true);setError("");
    try{await fn();await refresh();}catch(e){setError(String(e));}finally{setBusy(false);}
  }
  const locked=busy||running;
  return <div className="settings-section">
    <h2>Skills 技能管理</h2>
    <p>安装包含 SKILL.md 的本地目录。新技能默认禁用；请审查其内容后启用。启用技能供正式 OpenCode 任务使用，技能加载仍需权限审批。</p>
    <label>技能名称 <input value={name} onChange={e=>setName(e.target.value)} disabled={locked} placeholder="python-development"/></label>
    <button disabled={locked||!name.trim()} onClick={()=>void act(()=>window.localAgent.installSkill(name.trim()))}>安装本地技能</button>
    <button disabled={busy} onClick={()=>void act(refresh)}>刷新</button>
    {audit&&<pre>{audit}</pre>}
    {error&&<p role="alert">{error}</p>}
    {skills.length===0&&<p>暂无受管理技能。</p>}
    {skills.map(skill=><div key={skill.name+String(skill.enabled)}>
      <strong>{skill.name}</strong> — {skill.enabled?"已启用":"已禁用"}
      <button disabled={busy} onClick={()=>void act(async()=>{const a=await window.localAgent.auditSkill(skill.name);setAudit(skill.name+"：检查 "+a.files+" 项\u3002"+(a.issues.length?a.issues.map(i=>i.file+": "+i.risk).join("\n"):"未发现规则匹配风险（不代表安全）"));})}>安全审计</button>
      <button disabled={locked} onClick={()=>void act(()=>window.localAgent.enableSkill(skill.name,!skill.enabled))}>{skill.enabled?"禁用":"启用"}</button>
      <button disabled={locked||skill.enabled} onClick={()=>void act(()=>window.localAgent.uninstallSkill(skill.name))}>卸载</button>
    </div>)}
  </div>;
}
