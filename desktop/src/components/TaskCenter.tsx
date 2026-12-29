import {useEffect, useState, type FormEvent} from "react";
import {Modal} from "./Modal";
import type {ParameterValue,SkillParameterSchema} from "../../electron/skillParameters";

type Rule = {type:string; time?:string; at?:number; minutes?:number; days?:number[]; exclude?:string[]};
type WorkflowStep=({kind:"program";task:string;usePreviousOutput?:true}|{kind:"mcp";server:string;tool:string;
  arguments:Record<string,unknown>|null;argumentText?:string;usePreviousOutput?:string})&
  {ifPreviousContains?:string;key?:string;id?:string};
type WorkflowDraft={skill:string;scope:string;credential_id:string;policy:{
  mode:string;profiles:string[];requests:number;tokens:number;seconds:number;allowOnline:boolean;allowCharges:boolean
};parameters?:Record<string,ParameterValue>;steps?:WorkflowStep[]};
export const blankWorkflow=(skill="",scope="global"):WorkflowDraft=>({skill,scope,credential_id:"",policy:{
  mode:"fixed",profiles:[],requests:5,tokens:150000,seconds:240,allowOnline:false,allowCharges:false,
}});
export type ProgramOptions={
  runtime:string;program:string;executable:string;cwd:string;args:string[];env:Record<string,string>;
  script_policy:string;inherit_proxy:boolean;retry_seconds:number;output_file:string;output_marker:string;
  read_paths?:string[];report_dir?:string;include_git?:boolean;skills?:string[];mcp_actions?:string[];
  notify_success?:boolean;notify_failure?:boolean;
  overlap?:"skip"|"coalesce";
  workflow?:WorkflowDraft;
  native_skill?:{name:string;scope:string;digest?:string;parameters?:Record<string,ParameterValue>};
};
export type Task = {
  id?:string; revision?:number; title:string; kind:string; body:string; project_id:string; profile_id:string;
  target_file:string; expected:string; rule:Rule; zone:string; enabled:boolean; next_run_at?:number;
  missed:string; retries:number; timeout:number; authorized?:boolean;
  options?:ProgramOptions;
  source_thread_id?:string;
  source_project_id?:string;
};
type Run = {id:string; task_id:string; title:string; state:string; attempt:number; queued_at:number; scheduled_at?:number; finished_at?:number; code?:string; result?:string; model?:string; details?:{pid?:number;runtime?:string;duration_ms?:number;exit_code?:number;stdout?:string;stderr?:string;truncated?:boolean;cwd?:string;output_file?:string;
  download?:{received:number;total:number;bytesPerSecond:number}}};
type Data = {tasks:Task[]; runs:Run[]; projects:{id:string;path:string}[]; profiles:{id:string;label:string}[];
  automationProfiles?:{id:string;label:string;online:boolean}[];paused:boolean; background:boolean; history_days:number; autoStart?:boolean; supportsAutoStart?:boolean};
type WorkflowChoices={skills:{name:string;scope:string;origin:string;credentialOrigin:string;parameters?:SkillParameterSchema}[];credentials:{id:string;name:string;origin:string;kind:string}[];
  native?:{name:string;scope:string;parameters?:SkillParameterSchema}[];programs?:{id:string;title:string}[];servers?:{id:string;name:string}[]};
const labels = {once:"单次", interval:"固定间隔", daily:"每日", weekly:"每周", weekdays:"工作日"};
const states:Record<string,string> = {queued:"排队中",running:"运行中",retry_wait:"等待重试",waiting_approval:"需要授权",succeeded:"成功",partial:"部分完成",failed:"失败",cancelled:"已取消",interrupted:"已中断",skipped:"已跳过"};
const active = new Set(["queued","running","retry_wait"]);
export const blankProgram=():ProgramOptions=>({runtime:"python",program:"",executable:"",cwd:".",args:[],env:{},
  script_policy:"fixed",inherit_proxy:false,retry_seconds:15,output_file:"",output_marker:""});
const blank = ():Task => ({title:"",kind:"reminder",body:"",project_id:"",profile_id:"",target_file:"",expected:"",
  rule:{type:"daily",time:"09:00"},zone:Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
  enabled:true,missed:"skip",retries:0,timeout:240});
const format = (stamp?:number) => stamp == null ? "—" : new Date(stamp).toLocaleString();
function DownloadProgress({download}:{download:NonNullable<NonNullable<Run["details"]>["download"]>}){
  const mib=(value:number)=>(value/1024**2).toFixed(1);
  const known=download.total>0;
  const remaining=known&&download.bytesPerSecond>0?Math.ceil(Math.max(0,download.total-download.received)/download.bytesPerSecond):undefined;
  return <p role="status">已下载 {mib(download.received)} MiB{known?` / ${mib(download.total)} MiB`:""} · {mib(download.bytesPerSecond)} MiB/s
    {remaining!==undefined?` · 预计还需 ${remaining} 秒`:""}</p>;
}

function SkillInputs({schema,values,credentials,onChange,onPick}:{
  schema?:SkillParameterSchema;values?:Record<string,ParameterValue>;credentials:WorkflowChoices["credentials"];
  onChange:(field:string,value:ParameterValue)=>void;onPick:(kind:string,change:(value:string)=>void)=>void;
}){
  if(!schema?.fields.length)return null;
  return <fieldset className="scheduler-wide"><legend>Skill 参数</legend>
    {schema.fields.map(field=>{
      const value=values?.[field.id]??field.default??"";
      const setValue=(next:ParameterValue)=>onChange(field.id,next);
      return <div className="scheduler-row" key={field.id}>
        <label>{field.label}{field.type==="boolean"||field.type==="enum"||field.type==="credential"?
          <select aria-label={field.label} required={field.required} value={String(value)} onChange={event=>setValue(field.type==="boolean"&&event.target.value!==""?
            event.target.value==="true":event.target.value)}><option value="">请选择</option>
            {field.type==="boolean"?<><option value="true">是</option><option value="false">否</option></>:
             field.type==="credential"?credentials.map(item=><option key={item.id} value={item.id}>{item.name}</option>):
             field.choices?.map(item=><option key={item} value={item}>{item}</option>)}
          </select>:<input aria-label={field.label} required={field.required} type={["number","date","time","url"].includes(field.type)?field.type:"text"}
            value={String(value)} onChange={event=>setValue(field.type==="number"&&event.target.value!==""?event.target.valueAsNumber:event.target.value)}/>}
        </label>
        {(field.type==="file"||field.type==="directory")&&<button type="button" onClick={()=>onPick(field.type,setValue)}>浏览</button>}
      </div>;
    })}
  </fieldset>;
}
function localTimeInput(stamp?:number) {
  if(!Number.isFinite(stamp))return "";
  const instant=new Date(stamp!);
  return new Date(instant.getTime()-instant.getTimezoneOffset()*60000).toISOString().slice(0,16);
}

export function TaskCenter({onClose,initialTask,onNavigate}:{onClose:()=>void;initialTask?:Partial<Task>;onNavigate?:(project:string,thread?:string)=>Promise<void>}) {
  const [data,setData] = useState<Data | null>(null);
  const [draft,setDraft] = useState<Task | null>(initialTask?{...blank(),...initialTask,
    ...(initialTask.options?{options:{...blankProgram(),...initialTask.options}}:{})}:null);
  const [filter,setFilter]=useState("all");
  const [query,setQuery]=useState("");
  const [recommendation,setRecommendation]=useState("");
  const [trialId,setTrialId]=useState("");
  const [choices,setChoices]=useState<WorkflowChoices>({skills:[],credentials:[]});
  const [error,setError] = useState("");
  const [busy,setBusy] = useState(false);
  const [natural,setNatural] = useState("");
  const [draftProfile,setDraftProfile] = useState("");
  const [preview,setPreview] = useState<number | null>(null);
  useEffect(()=>{
    let closed = false;
    const update = () => void window.localAgent.scheduler("list").then(value=>{
      if(!closed) setData(value as Data);
    }).catch(()=>{if(!closed) setError("无法读取任务，等待本地数据服务。");});
    update();
    const timer = window.setInterval(update,2000);
    return ()=>{closed=true;window.clearInterval(timer);};
  },[]);
  const edit = (task:Task | null) => {setPreview(null);setRecommendation("");setDraft(task);};
  const set = <K extends keyof Task>(key:K,value:Task[K]) => {
    setPreview(null);setDraft(old=>old && {...old,[key]:value});
  };
  const setProgram=<K extends keyof ProgramOptions>(key:K,value:ProgramOptions[K])=>{
    setDraft(old=>old&&{...old,options:{...(old.options??blankProgram()),[key]:value}});
  };
  async function act(op:string,payload:Record<string,unknown>={},saved=false) {
    setBusy(true);setError("");
    try {
      const result=await window.localAgent.scheduler(op,payload);
      if(op==="desktop_job_template"){
        edit({...blank(),kind:"program",title:"电脑验收",body:"离线窗口检查或 Windows 沙盒验收",
          enabled:false,timeout:480,options:{...blankProgram(),program:String(result.program),
          executable:String(result.executable),cwd:String(result.cwd),args:["demo"],
          output_marker:"LCA_DESKTOP_PASS",notify_failure:true}});
      }
      if(op==="preview") setPreview(typeof result.next_run_at==="number" ? result.next_run_at : null);
      if(op==="draft") edit({...blank(),...result.task as Partial<Task>,enabled:false});
      if(op==="pick_program"&&result.task){
        const found=result.task as Partial<Task>&{warning?:string};
        setDraft(current=>current&&{...current,title:current.title||found.title||"",body:found.body||"",
          options:{...(current.options??blankProgram()),...found.options,executable:""}});
        setRecommendation(found.warning??"已识别可用运行环境，保存前可检查或修改。");
      }
      if(op==="pick_working_directory"&&typeof result.cwd==="string")setProgram("cwd",result.cwd);
      if((op==="test_program"||op==="test_workflow"||op==="test_native_skill")&&typeof result.run_id==="string")setTrialId(result.run_id);
      setData(await window.localAgent.scheduler("list") as Data);
      if(saved) edit(null);
    } catch(cause){setError(cause instanceof Error?cause.message:"任务中心操作失败");}
    finally{setBusy(false);}
  }
  const save = (event:FormEvent) => {
    event.preventDefault();
    if(draft) {
      const task=draft.kind==="program"?{...draft,options:program,body:draft.body||"运行本地脚本"}:draft;
      void act("save",{task,authorize:draft.kind!=="reminder"&&draft.enabled},true);
    }
  };
  const today=new Date().toDateString();
  const recent=data?.runs.filter(run=>run.finished_at && new Date(run.finished_at).toDateString()===today)??[];
  const program=draft?.options??blankProgram();
  const computerJob=draft?.kind==="program" && /(?:^|[\\/])computer_use_job\.py$/i.test(program.program);
  const jobMode=program.args[0]||"demo";
  const jobField=(name:string)=>program.args.find(arg=>arg.startsWith("--"+name+"="))?.slice(name.length+3)||"";
  const updateJobField=(name:string,value:string)=>{
    const args=program.args.filter(arg=>!arg.startsWith("--"+name+"="));
    if(value)args.push("--"+name+"="+value);
    setProgram("args",args);
  };
  const workflow=program.workflow;
  const native=draft?.kind==="smart"?program.native_skill:undefined;
  const trial=data?.runs.find(run=>run.id===trialId);
  const workflowProject=workflow||native?draft?.project_id:undefined;
  useEffect(()=>{
    let active=true;
    setChoices({skills:[],credentials:[]});
    if(workflowProject)void window.localAgent.scheduler("workflow_choices",{project_id:workflowProject})
      .then(result=>{if(active)setChoices(result as WorkflowChoices);})
      .catch(error=>{if(active)setError(String(error));});
    return ()=>{active=false;};
  },[workflowProject]);
  const chosenSkill=choices.skills.find(item=>item.name===workflow?.skill&&item.scope===workflow?.scope);
  const chosenNative=choices.native?.find(item=>item.name===native?.name&&item.scope===native?.scope);
  const pickParameter=(kind:string,change:(value:string)=>void)=>void window.localAgent.scheduler("pick_skill_parameter",
    {project_id:draft?.project_id,kind}).then(result=>{if(typeof result.value==="string")change(result.value);}).catch(error=>setError(String(error)));
  return <Modal title="任务中心" onClose={onClose} className="task-center" busy={busy}>
    {error&&<p role="alert">{error}</p>}
    {data&&<>
      <section className="scheduler-row">
        <button disabled={busy} onClick={()=>edit(blank())}>添加提醒</button>
        <button disabled={busy} onClick={()=>edit({...blank(),kind:"program",options:blankProgram()})}>添加本地任务</button>
        {window.localAgent.computerJobsAvailable && <>
          <button disabled={busy} onClick={()=>void act("desktop_job_template")}>添加电脑验收</button>
          <button disabled={busy} onClick={()=>void act("desktop_job_reports")}>电脑验收报告</button>
        </>}
        <button disabled={busy} onClick={()=>edit({...blank(),kind:"smart",timeout:0})}>添加 AI 任务</button>
        <button disabled={busy} onClick={()=>edit({...blank(),kind:"smart",title:"网站 Skill 任务",body:"执行已授权的网站工作流",
          timeout:0,options:{...blankProgram(),workflow:blankWorkflow()}})}>添加 Skill 任务</button>
      </section>
      <section className="scheduler-row">
        <button disabled={busy} onClick={()=>void act("paused",{value:!data.paused})}>{data.paused?"恢复调度":"暂停调度"}</button>
        <label><input type="checkbox" disabled={busy} checked={data.background} onChange={e=>void act("background",{value:e.target.checked})}/>关闭窗口后留在托盘</label>
        {data.supportsAutoStart&&<label><input type="checkbox" disabled={busy} checked={data.autoStart} onChange={e=>void act("login",{value:e.target.checked})}/>登录后自动启动</label>}
        <span>共 {data.tasks.length} · 启用 {data.tasks.filter(t=>t.enabled).length} · 运行 {data.runs.filter(r=>r.state==="running").length}
          {" · "}今日成功 {recent.filter(r=>r.state==="succeeded").length} · 失败 {recent.filter(r=>r.state==="failed").length}</span>
      </section>
      <details><summary>示例与自然语言草稿</summary>
        <div className="scheduler-row">
          <button onClick={()=>edit({...blank(),title:"工作日考勤提醒",body:"查看今日考勤记录。",rule:{type:"weekdays",time:"09:00"}})}>考勤提醒</button>
          <button onClick={()=>edit({...blank(),title:"下班前登记提醒",body:"如有加班，检查是否需要登记。",rule:{type:"weekdays",time:"17:30"}})}>登记提醒</button>
          <button onClick={()=>edit({...blank(),kind:"smart",timeout:0,title:"每日项目进展",body:"读取进展文件并核验标记。"})}>只读项目检查</button>
        </div>
        <label>描述<input value={natural} onChange={e=>setNatural(e.target.value)} placeholder="例如：每天 09:00 提醒我看进展" /></label>
        <label>草稿模型<select value={draftProfile} onChange={e=>setDraftProfile(e.target.value)}><option value="">仅解析固定提醒格式</option>{data.profiles.map(profile=><option key={profile.id} value={profile.id}>{profile.label}</option>)}</select></label>
        <button disabled={busy || !natural.trim()} onClick={()=>void act("draft",{text:natural,profile_id:draftProfile})}>生成草稿</button>
      </details>
      {draft&&<form className="scheduler-form" onSubmit={save}>
        <label>标题<input required value={draft.title} onChange={e=>set("title",e.target.value)} /></label>
        {!workflow&&<label>类型<select value={draft.kind} onChange={e=>{
          const kind=e.target.value;
          set("kind",kind);
          if(kind==="smart")set("timeout",0);
          else if(kind==="reminder"&&(draft.timeout===0||draft.timeout>900))set("timeout",240);
        }}><option value="reminder">本地提醒</option><option value="program">本地程序</option><option value="smart">AI 智能任务</option></select></label>}
        {draft.kind!=="program"&&!workflow&&<label className="scheduler-wide">内容<textarea required value={draft.body} onChange={e=>set("body",e.target.value)} /></label>}
        {draft.kind==="program"&&<>
          {computerJob && <fieldset className="scheduler-wide">
            <legend>电脑验收 · 不调用模型</legend>
            <label>执行位置<select value={jobMode} onChange={e=>setProgram("args",[e.target.value])}>
              <option value="demo">Windows 沙盒自检</option>
              <option value="observe">当前桌面 · 仅读取窗口</option>
              <option value="sandbox">Windows 沙盒 · 单文件程序</option>
            </select></label>
            {jobMode!=="observe" && <p>需预先启用 Windows 沙盒并构建执行器。仅使用可信程序。沙盒不联网，结果目录允许来宾写入。</p>}
            {jobMode!=="demo" && <>
              <label>目标 EXE 完整路径<input required value={jobField("exe")} onChange={e=>updateJobField("exe",e.target.value)}/></label>
              <label>窗口完整标题<input required maxLength={180} value={jobField("title")} onChange={e=>updateJobField("title",e.target.value)}/></label>
              <label>验收文字（整行匹配）<input required maxLength={180} value={jobField("expected")} onChange={e=>updateJobField("expected",e.target.value)}/></label>
              <label>观察秒数<input type="number" min={5} max={300} placeholder="60" value={jobField("seconds")} onChange={e=>updateJobField("seconds",e.target.value)}/></label>
              {jobMode==="sandbox" && <>
                <label>自动切换标签页（可选）<input maxLength={180} value={jobField("tab")} onChange={e=>updateJobField("tab",e.target.value)}/></label>
                <label><input type="checkbox" checked={program.args.includes("--failure-image")} onChange={e=>setProgram("args",e.target.checked ?
                  [...program.args,"--failure-image"]:program.args.filter(arg=>arg!=="--failure-image"))}/>超时保留沙盒前台目标截图</label>
              </>}
            </>}
            <p>参数随任务保存，请勿填写敏感信息。切换执行位置将清空参数。先测试运行，再启用定时任务。</p>
          </fieldset>}
          <label>运行环境<select aria-label="运行环境" value={program.runtime} onChange={e=>setProgram("runtime",e.target.value)}>
            {Object.entries({python:"Python",venv:"项目 .venv",uv:"uv 项目",powershell:"PowerShell",cmd:"BAT / CMD",exe:"EXE",node:"Node.js",bash:"Bash"}).map(([value,label])=><option key={value} value={value}>{label}</option>)}
          </select></label>
          <div className="scheduler-wide scheduler-path">
            <label>程序或脚本<input required value={program.program} onChange={e=>setProgram("program",e.target.value)}/></label>
            <button disabled={busy} type="button" onClick={()=>void act("pick_program",{project_id:draft.project_id})}>浏览脚本</button>
          </div>
          {recommendation&&<p className="scheduler-wide" role="status">{recommendation}</p>}
          <label><input type="checkbox" checked={!!program.notify_failure} onChange={e=>setProgram("notify_failure",e.target.checked)}/>失败时通知</label>
          <details className="scheduler-wide"><summary>程序高级设置</summary><div className="scheduler-form">
          <label>关联工程<select value={draft.project_id||""} onChange={e=>set("project_id",e.target.value)}><option value="">独立任务</option>{data.projects.map(p=><option key={p.id} value={p.id}>{p.path}</option>)}</select></label>
          <div className="scheduler-path">
            <label>工作目录<input required value={program.cwd} onChange={e=>setProgram("cwd",e.target.value)}/></label>
            <button disabled={busy} type="button" onClick={()=>void act("pick_working_directory",{project_id:draft.project_id})}>浏览目录</button>
          </div>
          <label>指定解释器（可选）<input value={program.executable} onChange={e=>setProgram("executable",e.target.value)}/></label>
          <label>脚本授权<select value={program.script_policy} onChange={e=>setProgram("script_policy",e.target.value)}>
            <option value="fixed">固定内容版本</option><option value="path">信任指定路径</option>
          </select></label>
          {computerJob ? <pre>{program.args.join("\n")}</pre> : <label>启动参数（每行一项）<textarea defaultValue={program.args.join("\n")} onChange={e=>setProgram("args",e.target.value===""?[]:e.target.value.split("\n"))}/></label>}
          <label>非敏感环境变量（每行 NAME=VALUE）<textarea defaultValue={Object.entries(program.env).map(([key,value])=>key+"="+value).join("\n")} onChange={e=>setProgram("env",Object.fromEntries(e.target.value.split("\n").filter(line=>line.includes("=")).map(line=>[line.slice(0,line.indexOf("=")),line.slice(line.indexOf("=")+1)])))}/></label>
          <label>结果文件（可选）<input value={program.output_file} onChange={e=>setProgram("output_file",e.target.value)}/></label>
          <label>stdout 验收标记（可选）<input value={program.output_marker} onChange={e=>setProgram("output_marker",e.target.value)}/></label>
          <label>重试间隔（秒）<input type="number" min={5} max={600} value={program.retry_seconds} onChange={e=>setProgram("retry_seconds",e.target.valueAsNumber)}/></label>
          <label><input type="checkbox" checked={program.inherit_proxy} onChange={e=>setProgram("inherit_proxy",e.target.checked)}/>继承应用代理地址</label>
          </div></details>
        </>}
        {workflow&&<>
          <label>工程<select aria-label="工作流工程" required value={draft.project_id} onChange={e=>set("project_id",e.target.value)}>
            <option value="">选择工程</option>{data.projects.map(item=><option key={item.id} value={item.id}>{item.path}</option>)}
          </select></label>
          <label>工作流技能<select aria-label="工作流技能" required value={workflow.skill?workflow.scope+":"+workflow.skill:""} onChange={event=>{
            const [scope,skill]=event.target.value.split(":");setProgram("workflow",{...workflow,scope,skill,credential_id:"",parameters:undefined});
          }}><option value="">选择已启用技能</option>{choices.skills.map(item=><option key={item.scope+":"+item.name}
            value={item.scope+":"+item.name}>{item.name} · {item.origin}</option>)}</select></label>
          <label>网站凭据<select aria-label="工作流凭据" required value={workflow.credential_id} onChange={event=>setProgram("workflow",{...workflow,credential_id:event.target.value})}>
            <option value="">选择该站点的密码凭据</option>{choices.credentials.filter(item=>item.origin===chosenSkill?.credentialOrigin&&item.kind!=="token").map(item=>
              <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
          <label>报告目录（工程相对路径）<input required value={program.report_dir??""} onChange={event=>setProgram("report_dir",event.target.value)}/></label>
          <SkillInputs schema={chosenSkill?.parameters} values={workflow.parameters}
            credentials={choices.credentials.filter(item=>item.origin===chosenSkill?.credentialOrigin)} onPick={pickParameter}
            onChange={(field,next)=>setProgram("workflow",{...workflow,parameters:{...workflow.parameters,[field]:next}})}/>
          <details className="scheduler-wide">
            <summary>模型分析前的程序与只读 MCP 步骤</summary>
            <p>步骤依次执行。本地程序可读取 LCA_WORKFLOW_ARTIFACT 和 LCA_WORKFLOW_SHA256。</p>
            {(workflow.steps??[]).map((step,index)=>{
              const change=(value:WorkflowStep)=>setProgram("workflow",{...workflow,steps:workflow.steps?.map((entry,at)=>index===at?value:entry)});
              return <fieldset key={step.key??step.id??index}>
                <legend>步骤 {index+1}</legend>
                {step.kind==="program"?<label>已授权程序<select aria-label="已授权程序" required value={step.task}
                  onChange={event=>change({...step,task:event.target.value})}>
                  <option value="">选择程序</option>
                  {choices.programs?.map(item=><option key={item.id} value={item.id}>{item.title}</option>)}
                </select></label>:<>
                  <label>可信 MCP 服务<select aria-label="可信 MCP 服务" required value={step.server} onChange={event=>change({...step,server:event.target.value})}>
                    <option value="">选择服务</option>
                    {choices.servers?.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}
                  </select></label>
                  <label>只读工具名称<input required value={step.tool} maxLength={128} onChange={event=>change({...step,tool:event.target.value})}/></label>
                  <label>JSON 参数<textarea aria-label="JSON 参数" required aria-invalid={step.arguments===null}
                    value={step.argumentText??JSON.stringify(step.arguments,null,2)}
                    onChange={event=>{
                      const argumentText=event.target.value;
                      let args:Record<string,unknown>|null=null;
                      try{
                        const decoded=JSON.parse(argumentText);
                        if(decoded&&typeof decoded==="object"&&!Array.isArray(decoded))args=decoded;
                      }catch{/* The user may still be typing. */}
                      event.target.setCustomValidity(args?"":"请输入 JSON 对象");
                      change({...step,argumentText,arguments:args});
                    }}/></label>
                </>}
                {index>0&&<>
                  <label>仅当前序结果包含文字时执行<input maxLength={256} value={step.ifPreviousContains??""}
                    onChange={event=>change({...step,ifPreviousContains:event.target.value||undefined})}/></label>
                  {step.kind==="program"?<label><input type="checkbox" checked={step.usePreviousOutput===true}
                    onChange={event=>change({...step,usePreviousOutput:event.target.checked?true:undefined})}/>
                    提供脱敏前序结果环境变量 LCA_WORKFLOW_PREVIOUS_OUTPUT</label>:
                    <label>接收脱敏前序结果的 MCP 参数名（可选）<input maxLength={64} value={step.usePreviousOutput??""}
                    onChange={event=>change({...step,usePreviousOutput:event.target.value||undefined})}/></label>}
                </>}
                <button type="button" onClick={()=>{
                  const remaining=workflow.steps?.filter((_,at)=>at!==index);
                  if(index===0&&remaining?.length)remaining[0]={...remaining[0],ifPreviousContains:undefined,usePreviousOutput:undefined};
                  setProgram("workflow",{...workflow,steps:remaining});
                }}>移除此步骤</button>
              </fieldset>;
            })}
            <button type="button" disabled={(workflow.steps?.length??0)>=16||!choices.programs?.length}
              onClick={()=>setProgram("workflow",{...workflow,steps:[...(workflow.steps??[]),{kind:"program",task:"",key:crypto.randomUUID()}]})}>添加本地程序步骤</button>
            <button type="button" disabled={(workflow.steps?.length??0)>=16||!choices.servers?.length}
              onClick={()=>setProgram("workflow",{...workflow,steps:[...(workflow.steps??[]),{kind:"mcp",server:"",tool:"",arguments:{},key:crypto.randomUUID()}]})}>添加只读 MCP 步骤</button>
          </details>
          <label>模型策略<select aria-label="模型策略" value={workflow.policy.mode} onChange={event=>setProgram("workflow",{...workflow,
            policy:{...workflow.policy,mode:event.target.value,profiles:event.target.value==="fixed"?workflow.policy.profiles.slice(0,1):workflow.policy.profiles}})}>
            <option value="fixed">固定模型</option><option value="priority">按优先级回退</option><option value="available">任意已授权可用模型</option>
            <option value="all">全部选中模型</option>
          </select></label>
          <fieldset className="scheduler-wide"><legend>授权模型</legend>
            {(data.automationProfiles??[]).map(item=><label key={item.id}><input type="checkbox" checked={workflow.policy.profiles.includes(item.id)}
              onChange={event=>setProgram("workflow",{...workflow,policy:{...workflow.policy,profiles:event.target.checked?
                workflow.policy.mode==="fixed"?[item.id]:[...workflow.policy.profiles,item.id]:
                workflow.policy.profiles.filter(id=>id!==item.id)}})}/>{item.label} · {item.online?"在线":"本地"}</label>)}
            {workflow.policy.profiles.map((id,index)=><div key={id} className="scheduler-row">
              <span>{index+1}. {data.automationProfiles?.find(item=>item.id===id)?.label??id}</span>
              <button type="button" disabled={index===0} onClick={()=>{
                const profiles=[...workflow.policy.profiles];[profiles[index-1],profiles[index]]=[profiles[index],profiles[index-1]];
                setProgram("workflow",{...workflow,policy:{...workflow.policy,profiles}});
              }}>上移</button>
            </div>)}
          </fieldset>
          <details className="scheduler-wide"><summary>模型预算与在线授权</summary><div className="scheduler-form">
            <label>允许向所选在线模型发送已校验文件<input type="checkbox" checked={workflow.policy.allowOnline}
              onChange={event=>setProgram("workflow",{...workflow,policy:{...workflow.policy,allowOnline:event.target.checked}})}/></label>
            <label>允许在线模型收费<input type="checkbox" checked={workflow.policy.allowCharges}
              onChange={event=>setProgram("workflow",{...workflow,policy:{...workflow.policy,allowCharges:event.target.checked}})}/></label>
            <label>模型请求预算<input type="number" min={1} max={32} value={workflow.policy.requests}
              onChange={event=>setProgram("workflow",{...workflow,policy:{...workflow.policy,requests:event.target.valueAsNumber}})}/></label>
            <label>保守 Token 预算<input type="number" min={128} max={2000000} value={workflow.policy.tokens}
              onChange={event=>setProgram("workflow",{...workflow,policy:{...workflow.policy,tokens:event.target.valueAsNumber}})}/></label>
            <label>单模型超时（秒）<input type="number" min={5} max={600} value={workflow.policy.seconds}
              onChange={event=>setProgram("workflow",{...workflow,policy:{...workflow.policy,seconds:event.target.valueAsNumber}})}/></label>
          </div></details>
        </>}
        {draft.kind==="smart"&&!workflow&&<>
          <label>工程<select aria-label="工程" required value={draft.project_id||""} onChange={e=>set("project_id",e.target.value)}><option value="">选择工程</option>{data.projects.map(p=><option key={p.id} value={p.id}>{p.path}</option>)}</select></label>
          <label>已保存的本地模型<select aria-label="已保存的本地模型" required value={draft.profile_id||""} onChange={e=>set("profile_id",e.target.value)}><option value="">选择模型</option>{data.profiles.map(p=><option key={p.id} value={p.id}>{p.label}</option>)}</select></label>
          <label className="scheduler-wide">授权文件或目录（相对路径，每行一个）<textarea
            defaultValue={program.read_paths?.join("\n")||draft.target_file} required
            onChange={e=>{set("target_file","");setProgram("read_paths",e.target.value.split("\n").map(s=>s.trim()).filter(Boolean));}}/></label>
          <label>报告目录（可选）<input value={program.report_dir??""} onChange={e=>setProgram("report_dir",e.target.value)} /></label>
          <label>实际结果校验标记（可选）<input value={draft.expected} onChange={e=>set("expected",e.target.value)} /></label>
          {native?<><p>原生技能 {native.name}</p><SkillInputs schema={chosenNative?.parameters} values={native.parameters}
            credentials={choices.credentials} onPick={pickParameter}
            onChange={(field,next)=>setProgram("native_skill",{...native,parameters:{...native.parameters,[field]:next}})}/></>:
            <label>已授权 Skills（逗号分隔，仅填写已启用名称）<input
              defaultValue={program.skills?.join(", ")??""} onChange={e=>setProgram("skills",e.target.value.split(",").map(s=>s.trim()).filter(Boolean))}/></label>}
          <label>已授权只读 MCP 动作（逗号分隔）<input
            defaultValue={program.mcp_actions?.join(", ")??""} onChange={e=>setProgram("mcp_actions",e.target.value.split(",").map(s=>s.trim()).filter(Boolean))}/></label>
          <label><input type="checkbox" checked={!!program.include_git} onChange={e=>setProgram("include_git",e.target.checked)}/>读取近期提交与 Git 状态</label>
        </>}
        <label>规则<select aria-label="规则" value={draft.rule.type} onChange={e=>set("rule",{type:e.target.value,time:"09:00",days:[0],minutes:60,at:Date.now()+60_000})}>{Object.entries(labels).map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></label>
        {["once","interval"].includes(draft.rule.type)?
          <label>开始时间（本地）<input type="datetime-local" required value={localTimeInput(draft.rule.at)} onChange={e=>set("rule",{...draft.rule,at:Date.parse(e.target.value)})}/></label>:
          <label>本地时间<input type="time" required value={draft.rule.time||""} onChange={e=>set("rule",{...draft.rule,time:e.target.value})}/></label>}
        {draft.rule.type==="interval"&&<label>间隔（分钟）<input type="number" min="1" max="10080" required value={draft.rule.minutes} onChange={e=>set("rule",{...draft.rule,minutes:e.target.valueAsNumber})}/></label>}
        {draft.rule.type==="weekly"&&<fieldset className="scheduler-wide"><legend>星期</legend>{["一","二","三","四","五","六","日"].map((day,i)=><label key={day}><input type="checkbox" checked={(draft.rule.days??[]).includes(i)} onChange={e=>set("rule",{...draft.rule,days:e.target.checked?[...(draft.rule.days??[]),i]:(draft.rule.days??[]).filter(d=>d!==i)})}/>{day}</label>)}</fieldset>}
        <details className="scheduler-wide"><summary>调度高级设置</summary><div className="scheduler-form">
        <label>调度时区<input required value={draft.zone} onChange={e=>set("zone",e.target.value)} /></label>
        {["daily","weekly","weekdays"].includes(draft.rule.type)&&<label className="scheduler-wide">排除日期（逗号分隔）<input key={draft.id??draft.title} defaultValue={(draft.rule.exclude??[]).join(", ")} onChange={e=>set("rule",{...draft.rule,exclude:e.target.value.split(",").map(s=>s.trim()).filter(Boolean)})}/></label>}
        <label>错过执行<select value={draft.missed} onChange={e=>set("missed",e.target.value)}><option value="skip">跳过</option><option value="coalesce">合并补一次</option></select></label>
        <label>超时（秒）<input type="number" min="5" max={draft.kind==="program"?86400:900} disabled={draft.timeout===0} required value={draft.timeout||""} onChange={e=>set("timeout",e.target.valueAsNumber)}/></label>
        {draft.kind!=="reminder"&&<label><input type="checkbox" checked={draft.timeout===0} onChange={e=>set("timeout",e.target.checked?0:240)}/>不限运行时间，授权后可手动取消</label>}
        <label>安全重试次数<input type="number" min="0" max="3" required value={draft.retries} onChange={e=>set("retries",e.target.valueAsNumber)}/></label>
        {draft.kind!=="reminder"&&<>
          <label>重叠执行<select value={program.overlap??"skip"} onChange={e=>setProgram("overlap",e.target.value as "skip"|"coalesce")}>
            <option value="skip">跳过本次</option><option value="coalesce">合并等待一次</option>
          </select></label>
          <label><input type="checkbox" checked={!!program.notify_success} onChange={e=>setProgram("notify_success",e.target.checked)}/>成功时通知</label>
          {draft.kind!=="program"&&<label><input type="checkbox" checked={!!program.notify_failure} onChange={e=>setProgram("notify_failure",e.target.checked)}/>失败时通知</label>}
        </>}
        </div></details>
        <label><input type="checkbox" checked={draft.enabled} onChange={e=>set("enabled",e.target.checked)}/>启用</label>
        <div className="scheduler-row scheduler-wide"><button disabled={busy||Boolean(workflow&&!workflow.policy.profiles.length)} type="submit">{draft.kind!=="reminder"&&draft.enabled?"授权并保存":"保存任务"}</button>
          {draft.kind==="program"&&<button disabled={busy||!draft.title.trim()||!program.program||Boolean(trial&&active.has(trial.state))} type="button"
            onClick={()=>void act("test_program",{task:{...draft,options:program,body:draft.body||"运行本地脚本"}})}>测试运行</button>}
          {workflow&&<button disabled={busy||!draft.title.trim()||!chosenSkill||!workflow.credential_id||!workflow.policy.profiles.length||
            !program.report_dir||Boolean(trial&&active.has(trial.state))} type="button"
            onClick={()=>void act("test_workflow",{task:draft})}>测试 Skill 一次</button>}
          {native&&<button disabled={busy||!chosenNative||!draft.profile_id||!program.read_paths?.length||Boolean(trial&&active.has(trial.state))}
            type="button" onClick={()=>void act("test_native_skill",{task:draft})}>测试原生技能一次</button>}
          <button type="button" onClick={()=>void act("preview",{task:draft})}>预览下次时间</button><button type="button" onClick={()=>edit(null)}>取消编辑</button>
          {preview!==null&&<output>{format(preview)}</output>}
        </div>
        {(draft.kind==="program"||workflow||native)&&trial&&<div className="scheduler-wide" aria-label="测试运行结果">
          <p role="status">{states[trial.state]??trial.state} · {trial.code||trial.result||"等待执行结果"}</p>
          {trial.details?.download&&<DownloadProgress download={trial.details.download}/>}
          {trial.details&&<>
            {draft.kind==="program"&&<p>{trial.details.cwd} · 退出码 {trial.details.exit_code??"—"} · {trial.details.duration_ms} ms</p>}
            {trial.details.stdout&&<pre>{trial.details.stdout}</pre>}
            {trial.details.stderr&&<pre>{trial.details.stderr}</pre>}
            {trial.details.output_file&&<p>{trial.details.output_file}</p>}
          </>}
          {active.has(trial.state)&&<button type="button" onClick={()=>void act("cancel",{id:trial.id})}>取消测试运行</button>}
        </div>}
      </form>}
      <h3>任务</h3>
      <label>搜索任务<input value={query} onChange={event=>setQuery(event.target.value)}/></label>
      <label>筛选<select value={filter} onChange={event=>setFilter(event.target.value)}>
        {Object.entries({all:"全部任务",reminder:"本地提醒",program:"本地程序",smart:"AI 智能任务",running:"运行中",paused:"已暂停",failed:"最近失败"}).map(([value,label])=><option key={value} value={value}>{label}</option>)}
      </select></label>
      {data.tasks.length===0&&<p>暂无定时任务。</p>}
      {data.tasks.filter(task=>{
        if(query.trim()&&!task.title.toLowerCase().includes(query.trim().toLowerCase()))return false;
        const last=data.runs.find(run=>run.task_id===task.id);
        return filter==="all"||filter===task.kind||(filter==="paused"&&!task.enabled)||
          (filter==="running"&&last?.state==="running")||(filter==="failed"&&last?.state==="failed");
      }).map(task=><article className="scheduler-item" key={task.id}>
        <strong>{task.title}</strong> <span>{task.options?.workflow?"Skill · "+task.options.workflow.skill:task.kind==="smart"?"AI 智能任务":task.kind==="program"?"本地程序":"本地提醒"}
          {" · "}{labels[task.rule.type as keyof typeof labels]} · {task.enabled?"已启用":"已停用"} · 下次 {format(task.next_run_at)}</span>
        {data.runs.find(run=>run.task_id===task.id)&&<p>
          {(()=>{const run=data.runs.find(item=>item.task_id===task.id)!;
            return `最近运行 ${format(run.finished_at??run.queued_at)} · ${states[run.state]??run.state}`;})()}
        </p>}
        <div className="scheduler-row">
          <button disabled={busy} onClick={()=>edit({...task,enabled:Boolean(task.enabled),options:{...blankProgram(),...task.options}})}>编辑</button>
          <button disabled={busy} onClick={()=>edit({...task,id:undefined,revision:undefined,title:task.title+"（副本）",enabled:false})}>复制</button>
          <button disabled={busy} onClick={()=>{
            if(!task.enabled&&task.kind!=="reminder"&&!task.authorized)
              edit({...task,enabled:true,options:{...blankProgram(),...task.options}});
            else void act("toggle",{id:task.id,enabled:!task.enabled});
          }}>{task.enabled?"停用":"启用"}</button>
          <button disabled={busy} onClick={()=>void act("run",{id:task.id})}>立即运行</button>
          {task.kind!=="reminder"&&task.authorized&&<button onClick={()=>void act("revoke",{id:task.id})}>撤销授权</button>}
          {task.project_id&&onNavigate&&<button onClick={()=>void onNavigate(task.project_id).then(onClose).catch(error=>setError(String(error)))}>打开工程</button>}
          {task.source_project_id&&task.source_thread_id&&onNavigate&&<button onClick={()=>void onNavigate(task.source_project_id!,task.source_thread_id).then(onClose).catch(error=>setError(String(error)))}>查看来源会话</button>}
          <button disabled={busy} onClick={()=>void act("delete",{id:task.id})}>删除任务</button>
        </div>
      </article>)}
      <h3>执行历史</h3>
      <label>普通结果保留<select value={data.history_days} disabled={busy} onChange={e=>void act("history",{days:Number(e.target.value)})}>
        {[0,7,30,90].map(days=><option key={days} value={days}>{days===0?"长期保留":days+" 天"}</option>)}
      </select></label>
      {data.runs.length===0&&<p>暂无执行记录。</p>}
      {data.runs.map(run=><article className="scheduler-item" key={run.id}>
        <strong>{run.title}</strong> <span>{states[run.state]??run.state} · {format(run.scheduled_at??run.queued_at)} · 尝试 {run.attempt}</span>
        {run.code&&<p>{run.code}</p>}{run.result&&<p>{run.result}</p>}{run.model&&<span>{run.model}</span>}
        {run.details&&<details><summary>运行日志 · PID {run.details.pid} · 退出码 {run.details.exit_code??"—"} · {run.details.duration_ms} ms</summary>
          <p>{run.id} · {run.details.runtime}{run.details.truncated?" · 日志已截断":""}</p>
          {run.details.cwd&&<p>{run.details.cwd}</p>}
          {run.details.output_file&&<p>{run.details.output_file}</p>}
          {run.details.download&&<DownloadProgress download={run.details.download}/>}
          {run.details.stdout&&<pre>{run.details.stdout}</pre>}{run.details.stderr&&<pre>{run.details.stderr}</pre>}
        </details>}
        <div className="scheduler-row">
          {active.has(run.state)&&<button disabled={busy} onClick={()=>void act("cancel",{id:run.id})}>取消运行</button>}
          {!active.has(run.state)&&data.tasks.some(task=>task.id===run.task_id)&&<button disabled={busy} onClick={()=>void act("run",{id:run.task_id})}>再次运行</button>}
          {run.code&&<button onClick={()=>void window.localAgent.copyText([run.id,run.code,states[run.state]].join("\n"))}>复制诊断</button>}
          {run.details?.output_file&&<button onClick={()=>void act("open_result_directory",{id:run.id})}>打开结果目录</button>}
        </div>
      </article>)}
    </>}
  </Modal>;
}
