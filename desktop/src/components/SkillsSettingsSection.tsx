import {useEffect,useState} from "react";
import Markdown from "react-markdown";
import {parameterTypes,type SkillParameter,type SkillParameterSchema} from "../../electron/skillParameters";
type Skill={name:string;enabled:boolean;recoveryRequired?:boolean};
type WorkflowForm={schema_version:1;origin:string;login:{page:string;username:string;password:string;submit:string;success:string;
  pageSeconds?:number;confirmationSeconds?:number;authOrigin?:string;redirectOrigins?:string[]};
  version:string;checksum:string;download:string;parameters?:SkillParameterSchema};
type Editor={name:string;manifest:string;edit:boolean;workflow?:WorkflowForm;parameters?:SkillParameterSchema};
const emptyWebsite=():WorkflowForm=>({schema_version:1,origin:"",login:{page:"/login",username:"",password:"",submit:"",success:""},
  version:"",checksum:"",download:""});

function ParameterEditor({schema,onChange,website=false}:{schema?:SkillParameterSchema;onChange:(value:SkillParameterSchema)=>void;website?:boolean}){
  const fields=schema?.fields??[];
  const edit=(index:number,patch:Partial<SkillParameter>)=>onChange({schema_version:1,fields:fields.map((field,i)=>i===index?{...field,...patch}:field)});
  return <fieldset><legend>运行参数</legend>
    {website?<p>网页查询和下载定位可通过双花括号引用参数，例如 <code>{"#release-{{channel}}"}</code>。</p>:
      <p>任务运行时向本地模型提供填写的参数，凭据引用由应用保留。</p>}
    {fields.map((field,index)=><div className="scheduler-row" key={index}>
      <label>参数标识<input value={field.id} onChange={event=>edit(index,{id:event.target.value})}/></label>
      <label>显示名称<input value={field.label} onChange={event=>edit(index,{label:event.target.value})}/></label>
      <label>参数类型<select value={field.type} onChange={event=>edit(index,{type:event.target.value as SkillParameter["type"],default:undefined,choices:undefined})}>
        {parameterTypes.map(item=><option key={item} value={item}>{item}</option>)}
      </select></label>
      <label><input type="checkbox" checked={field.required} onChange={event=>edit(index,{required:event.target.checked})}/>必填</label>
      {field.type==="enum"&&<label>枚举（逗号分隔）<input value={field.choices?.join(",")??""}
        onChange={event=>edit(index,{choices:event.target.value.split(",")})}/></label>}
      {field.type!=="credential"&&(field.type==="boolean"?<label>默认值<select value={field.default===undefined?"":String(field.default)}
        onChange={event=>edit(index,{default:event.target.value===""?undefined:event.target.value==="true"})}>
        <option value="">无</option><option value="true">是</option><option value="false">否</option>
      </select></label>:<label>默认值<input type={field.type==="number"?"number":field.type==="date"?"date":field.type==="time"?"time":"text"}
        value={typeof field.default==="boolean"?"":field.default??""} onChange={event=>edit(index,{default:event.target.value===""?undefined:
          field.type==="number"?event.target.valueAsNumber:event.target.value})}/></label>)}
      <button type="button" onClick={()=>onChange({schema_version:1,fields:fields.filter((_field,i)=>i!==index)})}>删除参数</button>
    </div>)}
    <button type="button" disabled={fields.length>=32} onClick={()=>onChange({schema_version:1,fields:[...fields,{id:"",label:"",type:"string",required:true}]})}>添加参数定义</button>
  </fieldset>;
}
export function SkillsSettingsSection({running,onAddTask,initialDraft}:{running:boolean;onAddTask?:(name:string,scope:string,website:boolean)=>void;
  initialDraft?:{name:string;manifest:string}}){
  const [skills,setSkills]=useState<Skill[]>([]);
  const [name,setName]=useState("");
  const [copy,setCopy]=useState<{source:string;name:string}>();
  const [builtins,setBuiltins]=useState<string[]>([]);
  useEffect(()=>{void window.localAgent.listBuiltinSkills().then(setBuiltins).catch(e=>setError(String(e)));},[]);
  const [scope,setScope]=useState("global");
  const [repo,setRepo]=useState("");
  const [revision,setRevision]=useState("");
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const [audit,setAudit]=useState("");
  const [editor,setEditor]=useState<Editor|null>(initialDraft?{...initialDraft,edit:false}:null);
  const [preview,setPreview]=useState(false);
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
    <label>范围 <select value={scope} disabled={locked} onChange={e=>{setSkills([]);setAudit("");setCopy(undefined);if(editor?.edit)setEditor(null);setScope(e.target.value);}}><option value="global">全局</option><option value="project">当前工程</option></select></label>
    <button disabled={locked} onClick={()=>{setPreview(false);setEditor({name:"",manifest:"---\nname: \ndescription: \n---\n\n## 操作说明\n",edit:false});}}>创建技能</button>
    {editor&&<section aria-label="技能编辑器">
      <label>技能标识<input disabled={locked||editor.edit} placeholder="example-skill" value={editor.name}
        onChange={event=>{
          const name=event.target.value;
          setEditor({...editor,name,manifest:editor.manifest.replace(/^name:.*$/m,"name: "+name)});
        }}/></label>
      <label>SKILL.md<textarea rows={12} disabled={locked} value={editor.manifest}
        onChange={event=>setEditor({...editor,manifest:event.target.value})}/></label>
      {!editor.workflow&&<ParameterEditor schema={editor.parameters} onChange={parameters=>setEditor({...editor,parameters})}/>}
      <details><summary>网站工作流</summary>
        {!editor.workflow?<button onClick={()=>setEditor({...editor,workflow:emptyWebsite()})}>配置网站工作流</button>:<>
          <div className="scheduler-form">
            {Object.entries({origin:"站点 Origin",version:"版本元素",checksum:"SHA256 元素",download:"下载链接元素"}).map(([key,label])=>
              <label key={key}>{label}<input value={editor.workflow?.[key as "origin"|"version"|"checksum"|"download"]}
                onChange={event=>setEditor({...editor,workflow:{...editor.workflow!,[key]:event.target.value}})}/></label>)}
            {Object.entries({page:"登录路径",username:"用户名元素",password:"密码元素",submit:"登录按钮",success:"成功标记"}).map(([key,label])=>
              <label key={key}>{label}<input value={editor.workflow?.login[key as "page"|"username"|"password"|"submit"|"success"]}
                onChange={event=>setEditor({...editor,workflow:{...editor.workflow!,login:{...editor.workflow!.login,[key]:event.target.value}}})}/></label>)}
            <label>授权认证站点 Origin（可选）<input value={editor.workflow.login.authOrigin??""}
              onChange={event=>setEditor({...editor,workflow:{...editor.workflow!,login:{...editor.workflow!.login,
                authOrigin:event.target.value||undefined}}})}/></label>
            <label>允许的登录跳转 Origin（每行一个）<textarea
              defaultValue={editor.workflow.login.redirectOrigins?.join("\n")??""}
              onChange={event=>setEditor({...editor,workflow:{...editor.workflow!,login:{...editor.workflow!.login,
                redirectOrigins:event.target.value.split(/\r?\n/).map(item=>item.trim()).filter(Boolean)}}})}/></label>
            {(["pageSeconds","confirmationSeconds"] as const).map((key,index)=><label key={key}>
              {index===0?"页面加载等待（秒）":"登录确认等待（秒）"}
              <input type="number" min={1} max={300} placeholder="60" value={editor.workflow?.login[key]??""}
                onChange={event=>setEditor({...editor,workflow:{...editor.workflow!,login:{...editor.workflow!.login,
                  [key]:event.target.value!==""?event.target.valueAsNumber:undefined}}})}/>
            </label>)}
          </div>
          <ParameterEditor website schema={editor.workflow.parameters} onChange={parameters=>setEditor({...editor,workflow:{...editor.workflow!,parameters}})}/>
        </>}
      </details>
      <div className="scheduler-row">
        <button disabled={locked||!editor.name} onClick={()=>void act(async()=>{
          await window.localAgent.editSkill(editor,scope);setEditor(null);
        })}>保存技能</button>
        <button onClick={()=>setPreview(!preview)}>{preview?"关闭预览":"预览 Markdown"}</button>
        <button disabled={locked} onClick={()=>setEditor(null)}>取消编辑</button>
      </div>
      {preview&&<div className="message-content"><Markdown skipHtml components={{img:()=>null,a:({children})=><span>{children}</span>}}>
        {editor.manifest.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/,"")}
      </Markdown></div>}
    </section>}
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
    {copy&&<div className="scheduler-row"><label>副本名称 <input value={copy.name} onChange={event=>setCopy({...copy,name:event.target.value})}/></label>
      <button disabled={locked||!copy.name.trim()} onClick={()=>void act(async()=>{
        await window.localAgent.copySkill(copy.source,copy.name.trim(),scope);setCopy(undefined);
      })}>保存副本</button><button disabled={busy} onClick={()=>setCopy(undefined)}>取消复制</button></div>}
    {skills.length===0&&<p>暂无受管理技能。</p>}
    {skills.map(skill=><div key={skill.name+String(skill.enabled)}>
      <strong>{skill.name}</strong> — {skill.recoveryRequired?"待恢复":skill.enabled?"已启用":"已禁用"}
      {skill.recoveryRequired?<button disabled={locked} onClick={()=>void act(()=>window.localAgent.rollbackSkill(skill.name,scope))}>从备份恢复</button>:<>
      <button disabled={busy} onClick={()=>void act(async()=>{const a=await window.localAgent.auditSkill(skill.name,scope);setAudit(skill.name+"：检查 "+a.files+" 项\u3002"+(a.issues.length?a.issues.map(i=>i.file+": "+i.risk).join("\n"):"未发现规则匹配风险（不代表安全）"));})}>安全审计</button>
      <button disabled={locked} onClick={()=>void act(()=>window.localAgent.enableSkill(skill.name,!skill.enabled,scope))}>{skill.enabled?"禁用":"启用"}</button>
      <button disabled={locked||skill.enabled} onClick={()=>void act(async()=>{
        const saved=await window.localAgent.readSkill(skill.name,scope);
        setPreview(false);setEditor({name:skill.name,manifest:saved.manifest,edit:true,
          workflow:saved.workflow as WorkflowForm|undefined,parameters:saved.parameters});
      })}>编辑 SKILL.md</button>
      {onAddTask&&skill.enabled&&<button disabled={locked} onClick={()=>void act(async()=>{
        const saved=await window.localAgent.readSkill(skill.name,scope);
        onAddTask(skill.name,scope,Boolean(saved.workflow));
      })}>添加到任务中心</button>}
      <button disabled={busy} onClick={()=>void act(()=>window.localAgent.openSkillFolder(skill.name,scope))}>打开技能目录</button>
      <button disabled={locked} onClick={()=>setCopy({source:skill.name,name:skill.name+"-copy"})}>复制技能</button>
      <button disabled={locked} onClick={()=>void act(()=>window.localAgent.exportSkill(skill.name,scope))}>导出技能目录</button>
      <button disabled={locked||skill.enabled} onClick={()=>void act(()=>window.localAgent.updateSkill(skill.name,scope))}>更新</button>
      <button disabled={locked||skill.enabled} onClick={()=>void act(()=>window.localAgent.discardSkillBackup(skill.name,scope))}>清理备份</button>
      <button disabled={locked||skill.enabled} onClick={()=>void act(()=>window.localAgent.rollbackSkill(skill.name,scope))}>回滚</button>
      <button disabled={locked||skill.enabled} onClick={()=>void act(()=>window.localAgent.uninstallSkill(skill.name,scope))}>卸载</button>
      </>}
    </div>)}
  </div>;
}
