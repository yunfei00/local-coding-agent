import {useEffect,useState,type ComponentProps} from "react";
import {Icon} from "./Icon";
import {Feedback,ManagementDialog,Mark,Search} from "./Management";
import {Modal} from "./Modal";
import {SkillEditor,type Editor} from "./SkillEditor";

type Skill={name:string;enabled:boolean;recoveryRequired?:boolean};
type Panel={mode:"editor";initial:Editor}|{mode:"import"}|{mode:"manage";name:string}|{mode:"copy";source:string};
type Tab="installed"|"builtin";
type CatalogNote={title:string;summary:string;icon:ComponentProps<typeof Icon>["name"];tone:string};
const catalog:Record<string,CatalogNote>={
  "presentation-design":{title:"PPT 演示文稿",summary:"规划逐页内容，制作可编辑的幻灯片并检查排版。",icon:"slide",tone:"orange"},
  "python-development":{title:"Python 开发",summary:"遵循项目约定修改代码，补充并运行回归测试。",icon:"code",tone:"blue"},
  "git-workflow":{title:"Git 工作流",summary:"检查工作区差异，保留已有改动并报告提交状态。",icon:"branch",tone:"purple"},
  "code-review":{title:"代码审查",summary:"定位代码缺陷、安全风险和可能的回归问题。",icon:"search",tone:"green"},
  "project-documentation":{title:"项目文档",summary:"根据实际工程编写安装、使用和维护说明。",icon:"book",tone:"blue"},
  "data-analysis":{title:"数据分析",summary:"核对数据质量、计算口径和分析依据。",icon:"chart",tone:"purple"},
  "server-diagnostics":{title:"服务器诊断",summary:"先做只读检查，列出异常证据和修复建议。",icon:"pulse",tone:"green"},
};
function skillInfo(name:string){
  return Object.hasOwn(catalog,name)?catalog[name]:undefined;
}

export function SkillsSettingsSection({running,onAddTask,initialDraft,onClose}:{
  running:boolean;onAddTask?:(name:string,scope:string,website:boolean)=>void;
  initialDraft?:{name:string;manifest:string};onClose?:()=>void;
}){
  const [skills,setSkills]=useState<Skill[]>([]);
  const [builtins,setBuiltins]=useState<string[]>([]);
  const [scope,setScope]=useState("global");
  const [tab,setTab]=useState<Tab>();
  const [query,setQuery]=useState("");
  const [filter,setFilter]=useState("");
  const [panel,setPanel]=useState<Panel|undefined>(initialDraft?{mode:"editor",initial:{...initialDraft,edit:false}}:undefined);
  const [name,setName]=useState("");
  const [source,setSource]=useState("folder");
  const [repo,setRepo]=useState("");
  const [revision,setRevision]=useState("");
  const [busy,setBusy]=useState(false);
  const [loading,setLoading]=useState(true);
  const [error,setError]=useState("");
  const [message,setMessage]=useState("");
  const [audit,setAudit]=useState("");
  const api=window.localAgent;
  const locked=busy||running||loading;
  const activeTab=tab??(onClose&&!skills.length&&builtins.length?"builtin":"installed");
  const current=panel?.mode==="manage"?skills.find(skill=>skill.name===panel.name):undefined;
  const place=scope==="global"?"全局":"当前工程";

  useEffect(()=>{
    let stale=false;
    setLoading(true);
    void Promise.all([api.listSkills(scope),api.listBuiltinSkills()]).then(([items,available])=>{
      if(!stale){setSkills(items);setBuiltins(available);}
    }).catch(e=>{if(!stale)setError(String(e));}).finally(()=>{if(!stale)setLoading(false);});
    return ()=>{stale=true;};
  },[scope,api]);
  function open(next?:Panel){
    setError("");setMessage("");setAudit("");setPanel(next);
  }
  function showInstalled(notice:string){
    open();setMessage(notice);setTab("installed");setQuery("");setFilter("");
  }
  async function act(work:()=>Promise<unknown>,refresh=true){
    setBusy(true);setError("");setMessage("");setAudit("");
    try{
      await work();
      if(refresh)setSkills(await api.listSkills(scope));
    }catch(e){setError(e instanceof Error?e.message:String(e));}
    finally{setBusy(false);}
  }
  function toggle(skill:Skill){
    return <button className="mg-switch" aria-label={skill.enabled?"禁用":"启用"} aria-pressed={skill.enabled}
      title={(skill.enabled?"禁用 ":"启用 ")+skill.name} disabled={locked}
      onClick={()=>void act(()=>api.enableSkill(skill.name,!skill.enabled,scope))}><span/></button>;
  }
  function addTask(skill:Skill){
    return onAddTask&&skill.enabled&&<button disabled={locked} onClick={()=>void act(async()=>{
      const saved=await api.readSkill(skill.name,scope);
      onAddTask(skill.name,scope,Boolean(saved.workflow));
    },false)}><Icon name="task"/>添加到任务中心</button>;
  }

  const dialog={error,busy,onClose:()=>open()};
  const cancel=<button disabled={busy} onClick={()=>open()}>取消</button>;
  function renderPanel(){
    if(panel?.mode==="editor")return <SkillEditor initial={panel.initial} scope={scope} locked={locked}
      busy={busy} error={error} close={()=>open()} save={(editor,destination)=>void act(async()=>{
        await api.editSkill(editor,destination);
        if(destination!==scope){setSkills([]);setScope(destination);}
        else setSkills(await api.listSkills(scope));
        showInstalled(editor.name+" 已保存，请检查后启用。");
      },false)}/>;
    if(panel?.mode==="copy")return <ManagementDialog {...dialog} title="复制技能" footer={<>
      {cancel}<button className="mg-primary" disabled={locked||!name.trim()} onClick={()=>void act(async()=>{
        await api.copySkill(panel.source,name.trim(),scope);showInstalled("副本已保存，默认禁用。");
      })}>保存副本</button></>}>
      <p>{place} · {panel.source}</p>
      <label>副本名称<input autoFocus value={name} onChange={event=>setName(event.target.value)}/></label>
    </ManagementDialog>;
    if(panel?.mode==="import")return <ManagementDialog {...dialog} title="导入技能" footer={<>
      {cancel}<button className="mg-primary" disabled={locked||!name.trim()||(source==="github"&&(!repo.trim()||!/^[a-f0-9]{40}$/i.test(revision.trim())))}
        onClick={()=>void act(async()=>{
          const id=name.trim();
          if(source==="folder"){
            if((await api.installSkill(id,scope)).canceled)return;
          }else if(source==="zip")await api.installSkillZip(id,scope);
          else await api.installGitHubSkill(id,repo.trim(),revision.trim(),scope);
          const items=await api.listSkills(scope);
          setSkills(items);
          if(items.some(item=>item.name===id))showInstalled(id+" 已导入，请检查后启用。");
        },false)}>{source==="folder"?"选择目录":source==="zip"?"选择 ZIP 文件":"从 GitHub 安装"}</button></>}>
      <div className="mg-segments">
        {Object.entries({folder:"本地目录",zip:"ZIP 压缩包",github:"GitHub"}).map(([key,label])=>
          <button key={key} aria-pressed={source===key} disabled={busy} onClick={()=>setSource(key)}>{label}</button>)}
      </div>
      <p>安装范围为{place}。请使用与 SKILL.md 中 name 一致的标识。</p>
      <label>技能标识<input autoFocus value={name} disabled={locked} placeholder="example-skill" onChange={e=>setName(e.target.value)}/></label>
      {source==="github"&&<>
        <label>GitHub 仓库<input value={repo} onChange={e=>setRepo(e.target.value)} placeholder="owner/repository" disabled={locked}/></label>
        <label>提交 SHA<input value={revision} onChange={e=>setRevision(e.target.value)} placeholder="40 位完整提交哈希" disabled={locked}/></label>
      </>}
    </ManagementDialog>;
    if(!current)return null;
    const id=current.name;
    const disabled=locked||current.enabled;
    return <ManagementDialog {...dialog} title="管理技能" footer={<>
      <button disabled={disabled} className="mg-danger mg-left" onClick={()=>void act(async()=>{await api.uninstallSkill(id,scope);open();})}>卸载</button>
      <button disabled={busy} onClick={()=>open()}>完成</button>
    </>}>
      <div className="mg-between">
        <div className="mg-info"><strong>{id}</strong><p>{place} · {current.enabled?"已启用":"已禁用"}</p></div>
        {toggle(current)}
      </div>
      <div className="mg-buttons">
        <button disabled={busy} onClick={()=>void act(async()=>{
          const a=await api.auditSkill(id,scope);
          setAudit("已检查 "+a.files+" 项\n"+(a.issues.length?a.issues.map(i=>i.file+" · "+i.risk).join("\n"):"未匹配风险规则，仍需人工检查内容。"));
        },false)}><Icon name="shield"/>安全审计</button>
        <button disabled={busy} onClick={()=>void act(()=>api.openSkillFolder(id,scope),false)}><Icon name="folder"/>打开技能目录</button>
        {addTask(current)}
      </div>
      {audit&&<pre role="status">{audit}</pre>}
      <h3>内容与副本</h3>
      <div className="mg-buttons">
        <button disabled={disabled} onClick={()=>void act(async()=>{
          const saved=await api.readSkill(id,scope);
          open({mode:"editor",initial:{name:id,manifest:saved.manifest,edit:true,
            workflow:saved.workflow as Editor["workflow"],parameters:saved.parameters}});
        },false)}>编辑 SKILL.md</button>
        <button disabled={locked} onClick={()=>{setName(id+"-copy");open({mode:"copy",source:id});}}>复制技能</button>
        <button disabled={locked} onClick={()=>void act(()=>api.exportSkill(id,scope),false)}>导出技能目录</button>
      </div>
      <h3>版本与备份</h3>
      {current.enabled&&<p>请先禁用此技能，再编辑、更新、管理备份或卸载。</p>}
      <div className="mg-buttons">
        <button disabled={disabled} onClick={()=>void act(()=>api.updateSkill(id,scope))}>从目录更新</button>
        <button disabled={disabled} onClick={()=>void act(()=>api.rollbackSkill(id,scope))}>回滚</button>
        <button disabled={disabled} onClick={()=>void act(()=>api.discardSkillBackup(id,scope))}>清理备份</button>
      </div>
    </ManagementDialog>;
  }

  const actions=<div className="mg-buttons">
    <button disabled={locked} onClick={()=>{setName("");setRepo("");setRevision("");setSource("folder");open({mode:"import"});}}>
      <Icon name="import"/>导入
    </button>
    <button className="mg-primary" disabled={locked} onClick={()=>open({mode:"editor",initial:{
      name:"",manifest:"---\nname: \ndescription: \n---\n\n## 操作说明\n",edit:false
    }})}><Icon name="plus"/>创建技能</button>
  </div>;
  const installed=activeTab==="installed";
  const names=(installed?skills.filter(s=>!filter||(filter==="enabled"?s.enabled:!s.enabled)).map(s=>s.name):builtins)
    .filter(id=>[id,skillInfo(id)?.title,skillInfo(id)?.summary].join(" ").toLowerCase().includes(query.trim().toLowerCase()));
  const grid=Boolean(onClose)||!installed;
  const content=<>
    <div className="mg-tabs">
      <button aria-pressed={installed} onClick={()=>{setTab("installed");setQuery("");}}>已安装 <span>{skills.length}</span></button>
      <button aria-pressed={!installed} onClick={()=>{setTab("builtin");setQuery("");}}>内置技能 <span>{builtins.length}</span></button>
      <div className="mg-segments" role="group" aria-label="技能范围">
        {["global","project"].map(value=><button key={value} aria-pressed={value===scope} disabled={busy}
          onClick={()=>{
            if(scope===value)return;
            setLoading(true);setSkills([]);setQuery("");setFilter("");setTab(undefined);open();setScope(value);
          }}>{value==="global"?"全局":"当前工程"}</button>)}
      </div>
    </div>
    <div className="mg-toolbar">
      <Search label="搜索技能名称或用途" value={query} change={setQuery}/>
      {installed&&<select aria-label="筛选技能状态" value={filter} onChange={e=>setFilter(e.target.value)}>
        <option value="">全部状态</option><option value="enabled">已启用</option><option value="disabled">未启用</option>
      </select>}
      <button title="刷新技能" aria-label="刷新技能" className="mg-icon" disabled={busy||loading}
        onClick={()=>void act(async()=>setBuiltins(await api.listBuiltinSkills()))}><Icon name="refresh"/></button>
    </div>
    {!panel&&<Feedback error={error} message={message}/>}
    {running&&<p role="status">任务运行中，结束后可更改技能。</p>}
    <div className="mg-results">
      {loading?<p role="status">正在读取技能…</p>:names.length?
        <div className={grid?"mg-grid":"mg-list"}>
          {names.map(id=>{
            const skill=skills.find(s=>s.name===id);
            const info=skillInfo(id);
            return <article key={id} className={grid?"mg-card":"mg-row"}>
              <Mark icon={info?.icon??"layers"} tone={info?.tone}/>
              <div className="mg-info">
                <strong>{info?.title??id}</strong>
                {info&&<p>{id}</p>}
                {!info&&<p>{place}技能</p>}
              </div>
              {grid&&info&&<p className="mg-summary">{info.summary}</p>}
              <div className="mg-buttons">
                {skill?.recoveryRequired?<button disabled={locked} onClick={()=>void act(()=>api.rollbackSkill(id,scope))}>从备份恢复</button>:
                  skill?<>{installed&&<span className={"mg-state"+(skill.enabled?" is-on":"")}>{skill.enabled?"已启用":"已禁用"}</span>}
                    {!installed&&<span className="mg-state">已安装</span>}
                    {addTask(skill)}
                    <button disabled={busy} onClick={()=>open({mode:"manage",name:id})}>管理</button>
                    {toggle(skill)}
                  </>:<button disabled={locked} onClick={()=>void act(async()=>{
                    await api.installBuiltinSkill(id,scope);
                    setTab("builtin");setMessage(id+" 已安装，默认禁用。请检查内容后启用。");
                  })}><Icon name="plus"/>安装</button>}
              </div>
            </article>;
          })}
        </div>:<div className="mg-empty">
          <Mark icon={query||filter?"search":"layers"}/>
          {query||filter?<><h3>没有匹配的技能</h3><button onClick={()=>{setQuery("");setFilter("");}}>清除筛选</button></>:
            <><h3>{installed?place+"还没有安装技能":"暂无内置技能"}</h3>
              {installed&&<button onClick={()=>setTab("builtin")}>浏览内置技能 <Icon name="forward"/></button>}</>}
        </div>}
    </div>
    <div className="mg-note"><Icon name="shield"/>新技能默认禁用。启用前请检查内容，运行时仍需遵守权限设置。</div>
  </>;
  const detail=renderPanel();
  if(onClose)return detail??<Modal className="management mg-center" title="技能中心" onClose={onClose} busy={busy} actions={actions}>
    {content}
  </Modal>;
  return <section className="settings-section management">
    <header className="mg-header">
      <div><h2>技能管理</h2><p>管理 OpenCode 可以使用的技能及其生效范围。</p></div>
      {actions}
    </header>
    {content}
    {detail}
  </section>;
}
