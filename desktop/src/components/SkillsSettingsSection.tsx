import {useEffect,useState} from "react";
type Skill={name:string;enabled:boolean;recoveryRequired?:boolean};
export function SkillsSettingsSection({running}:{running:boolean}){
  const [skills,setSkills]=useState<Skill[]>([]);
  const [name,setName]=useState("");
  const [builtins,setBuiltins]=useState<string[]>([]);
  useEffect(()=>{void window.localAgent.listBuiltinSkills().then(setBuiltins).catch(e=>setError(String(e)));},[]);
  const [scope,setScope]=useState("global");
  const [repo,setRepo]=useState("");
  const [revision,setRevision]=useState("");
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const [audit,setAudit]=useState("");
  async function refresh(){setSkills(await window.localAgent.listSkills(scope));}
  useEffect(()=>{void refresh().catch(e=>setError(String(e)));},[scope]);
  async function act(fn:()=>Promise<unknown>){
    setBusy(true);setError("");
    try{await fn();await refresh();}catch(e){setError(String(e));}finally{setBusy(false);}
  }
  const locked=busy||running;
  return <div className="settings-section">
    <h2>Skills 技能管理</h2>
    <p>安装包含 SKILL.md 的本地目录。新技能默认禁用；请审查其内容后启用。启用技能供正式 OpenCode 任务使用，技能加载仍需权限审批。</p>
    <label>范围 <select value={scope} disabled={locked} onChange={e=>{setSkills([]);setAudit("");setScope(e.target.value);}}><option value="global">全局</option><option value="project">当前工程</option></select></label>
    <label>技能名称 <input value={name} onChange={e=>setName(e.target.value)} disabled={locked} placeholder="python-development"/></label>
    <button disabled={locked||!name.trim()} onClick={()=>void act(()=>window.localAgent.installSkill(name.trim(),scope))}>安装本地技能</button>
    <button disabled={locked||!name.trim()} onClick={()=>void act(()=>window.localAgent.installSkillZip(name.trim(),scope))}>安装 ZIP</button>
    <label>GitHub 仓库 <input value={repo} onChange={e=>setRepo(e.target.value)} placeholder="owner/repository" disabled={locked}/></label>
    <label>提交 SHA <input value={revision} onChange={e=>setRevision(e.target.value)} disabled={locked}/></label>
    <button disabled={locked||!name.trim()||!repo||!/^[a-f0-9]{40}$/i.test(revision)} onClick={()=>void act(()=>window.localAgent.installGitHubSkill(name.trim(),repo,revision,scope))}>从 GitHub 安装</button>
    <button disabled={busy} onClick={()=>void act(refresh)}>刷新</button>
    <h3>内置技能（按需安装）</h3>
    {builtins.map(item=><button key={item} disabled={locked||skills.some(s=>s.name===item)} onClick={()=>void act(()=>window.localAgent.installBuiltinSkill(item,scope))}>{item}</button>)}
    {audit&&<pre>{audit}</pre>}
    {error&&<p role="alert">{error}</p>}
    {skills.length===0&&<p>暂无受管理技能。</p>}
    {skills.map(skill=><div key={skill.name+String(skill.enabled)}>
      <strong>{skill.name}</strong> — {skill.recoveryRequired?"待恢复":skill.enabled?"已启用":"已禁用"}
      {skill.recoveryRequired?<button disabled={locked} onClick={()=>void act(()=>window.localAgent.rollbackSkill(skill.name,scope))}>从备份恢复</button>:<>
      <button disabled={busy} onClick={()=>void act(async()=>{const a=await window.localAgent.auditSkill(skill.name,scope);setAudit(skill.name+"：检查 "+a.files+" 项\u3002"+(a.issues.length?a.issues.map(i=>i.file+": "+i.risk).join("\n"):"未发现规则匹配风险（不代表安全）"));})}>安全审计</button>
      <button disabled={locked} onClick={()=>void act(()=>window.localAgent.enableSkill(skill.name,!skill.enabled,scope))}>{skill.enabled?"禁用":"启用"}</button>
      <button disabled={locked||skill.enabled} onClick={()=>void act(()=>window.localAgent.updateSkill(skill.name,scope))}>更新</button>
      <button disabled={locked||skill.enabled} onClick={()=>void act(()=>window.localAgent.discardSkillBackup(skill.name,scope))}>清理备份</button>
      <button disabled={locked||skill.enabled} onClick={()=>void act(()=>window.localAgent.rollbackSkill(skill.name,scope))}>回滚</button>
      <button disabled={locked||skill.enabled} onClick={()=>void act(()=>window.localAgent.uninstallSkill(skill.name,scope))}>卸载</button>
      </>}
    </div>)}
  </div>;
}
