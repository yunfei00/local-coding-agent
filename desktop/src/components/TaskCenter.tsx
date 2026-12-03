import {useEffect, useState, type FormEvent} from "react";
import {Modal} from "./Modal";

type Rule = {type:string; time?:string; at?:number; minutes?:number; days?:number[]; exclude?:string[]};
export type ProgramOptions={
  runtime:string;program:string;executable:string;cwd:string;args:string[];env:Record<string,string>;
  script_policy:string;inherit_proxy:boolean;retry_seconds:number;output_file:string;output_marker:string;
  read_paths?:string[];report_dir?:string;include_git?:boolean;skills?:string[];mcp_actions?:string[];
  notify_success?:boolean;notify_failure?:boolean;
  overlap?:"skip"|"coalesce";
};
export type Task = {
  id?:string; revision?:number; title:string; kind:string; body:string; project_id:string; profile_id:string;
  target_file:string; expected:string; rule:Rule; zone:string; enabled:boolean; next_run_at?:number;
  missed:string; retries:number; timeout:number; authorized?:boolean;
  options?:ProgramOptions;
  source_thread_id?:string;
  source_project_id?:string;
};
type Run = {id:string; task_id:string; title:string; state:string; attempt:number; queued_at:number; scheduled_at?:number; finished_at?:number; code?:string; result?:string; model?:string; details?:{pid?:number;runtime?:string;duration_ms?:number;exit_code?:number;stdout?:string;stderr?:string;truncated?:boolean}};
type Data = {tasks:Task[]; runs:Run[]; projects:{id:string;path:string}[]; profiles:{id:string;label:string}[]; paused:boolean; background:boolean; history_days:number; autoStart?:boolean; supportsAutoStart?:boolean};
const labels = {once:"单次", interval:"固定间隔", daily:"每日", weekly:"每周", weekdays:"工作日"};
const states:Record<string,string> = {queued:"排队中",running:"运行中",retry_wait:"等待重试",waiting_approval:"需要授权",succeeded:"成功",partial:"部分完成",failed:"失败",cancelled:"已取消",interrupted:"已中断",skipped:"已跳过"};
const active = new Set(["queued","running","retry_wait"]);
export const blankProgram=():ProgramOptions=>({runtime:"python",program:"",executable:"",cwd:".",args:[],env:{},
  script_policy:"fixed",inherit_proxy:false,retry_seconds:15,output_file:"",output_marker:""});
const blank = ():Task => ({title:"",kind:"reminder",body:"",project_id:"",profile_id:"",target_file:"",expected:"",
  rule:{type:"daily",time:"09:00"},zone:Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
  enabled:false,missed:"skip",retries:0,timeout:240});
const format = (stamp?:number) => stamp == null ? "—" : new Date(stamp).toLocaleString();

export function TaskCenter({onClose,initialTask,onNavigate}:{onClose:()=>void;initialTask?:Partial<Task>;onNavigate?:(project:string,thread?:string)=>Promise<void>}) {
  const [data,setData] = useState<Data | null>(null);
  const [draft,setDraft] = useState<Task | null>(initialTask?{...blank(),...initialTask,
    ...(initialTask.options?{options:{...blankProgram(),...initialTask.options}}:{})}:null);
  const [filter,setFilter]=useState("all");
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
  const edit = (task:Task | null) => {setPreview(null);setDraft(task);};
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
      if(op==="preview") setPreview(typeof result.next_run_at==="number" ? result.next_run_at : null);
      if(op==="draft") edit({...blank(),...result.task as Partial<Task>,enabled:false});
      setData(await window.localAgent.scheduler("list") as Data);
      if(saved) edit(null);
    } catch(cause){setError(cause instanceof Error?cause.message:"任务中心操作失败");}
    finally{setBusy(false);}
  }
  const save = (event:FormEvent) => {
    event.preventDefault();
    if(draft) void act("save",{task:draft,authorize:draft.kind!=="reminder"&&draft.enabled},true);
  };
  const today=new Date().toDateString();
  const recent=data?.runs.filter(run=>run.finished_at && new Date(run.finished_at).toDateString()===today)??[];
  const program=draft?.options??blankProgram();
  return <Modal title="任务中心" onClose={onClose} className="task-center" busy={busy}>
    {error&&<p role="alert">{error}</p>}
    {data&&<>
      <section className="scheduler-row">
        <button disabled={busy} onClick={()=>edit(blank())}>新建任务</button>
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
          <button onClick={()=>edit({...blank(),kind:"smart",title:"每日项目进展",body:"读取进展文件并核验标记。"})}>只读项目检查</button>
        </div>
        <label>描述<input value={natural} onChange={e=>setNatural(e.target.value)} placeholder="例如：每天 09:00 提醒我看进展" /></label>
        <label>草稿模型<select value={draftProfile} onChange={e=>setDraftProfile(e.target.value)}><option value="">仅解析固定提醒格式</option>{data.profiles.map(profile=><option key={profile.id} value={profile.id}>{profile.label}</option>)}</select></label>
        <button disabled={busy || !natural.trim()} onClick={()=>void act("draft",{text:natural,profile_id:draftProfile})}>生成草稿</button>
      </details>
      {draft&&<form className="scheduler-form" onSubmit={save}>
        <label>标题<input required value={draft.title} onChange={e=>set("title",e.target.value)} /></label>
        <label>类型<select value={draft.kind} onChange={e=>set("kind",e.target.value)}><option value="reminder">本地提醒</option><option value="program">本地程序</option><option value="smart">AI 智能任务</option></select></label>
        <label className="scheduler-wide">内容<textarea required value={draft.body} onChange={e=>set("body",e.target.value)} /></label>
        {draft.kind==="program"&&<>
          <label>关联工程<select value={draft.project_id||""} onChange={e=>set("project_id",e.target.value)}><option value="">独立任务</option>{data.projects.map(p=><option key={p.id} value={p.id}>{p.path}</option>)}</select></label>
          <label>运行环境<select value={program.runtime} onChange={e=>setProgram("runtime",e.target.value)}>
            {Object.entries({python:"Python",venv:"项目 .venv",uv:"uv 项目",powershell:"PowerShell",cmd:"BAT / CMD",exe:"EXE",node:"Node.js",bash:"Bash"}).map(([value,label])=><option key={value} value={value}>{label}</option>)}
          </select></label>
          <label>程序或脚本<input required value={program.program} onChange={e=>setProgram("program",e.target.value)}/></label>
          <label>工作目录<input required value={program.cwd} onChange={e=>setProgram("cwd",e.target.value)}/></label>
          <label>指定解释器（可选）<input value={program.executable} onChange={e=>setProgram("executable",e.target.value)}/></label>
          <label>脚本授权<select value={program.script_policy} onChange={e=>setProgram("script_policy",e.target.value)}>
            <option value="fixed">固定内容版本</option><option value="path">信任指定路径</option>
          </select></label>
          <label>启动参数（每行一项）<textarea defaultValue={program.args.join("\n")} onChange={e=>setProgram("args",e.target.value===""?[]:e.target.value.split("\n"))}/></label>
          <label>非敏感环境变量（每行 NAME=VALUE）<textarea defaultValue={Object.entries(program.env).map(([key,value])=>key+"="+value).join("\n")} onChange={e=>setProgram("env",Object.fromEntries(e.target.value.split("\n").filter(line=>line.includes("=")).map(line=>[line.slice(0,line.indexOf("=")),line.slice(line.indexOf("=")+1)])))}/></label>
          <label>结果文件（可选）<input value={program.output_file} onChange={e=>setProgram("output_file",e.target.value)}/></label>
          <label>stdout 验收标记（可选）<input value={program.output_marker} onChange={e=>setProgram("output_marker",e.target.value)}/></label>
          <label>重试间隔（秒）<input type="number" min={5} max={600} value={program.retry_seconds} onChange={e=>setProgram("retry_seconds",e.target.valueAsNumber)}/></label>
          <label><input type="checkbox" checked={program.inherit_proxy} onChange={e=>setProgram("inherit_proxy",e.target.checked)}/>继承应用代理地址</label>
        </>}
        {draft.kind==="smart"&&<>
          <label>工程<select required value={draft.project_id||""} onChange={e=>set("project_id",e.target.value)}><option value="">选择工程</option>{data.projects.map(p=><option key={p.id} value={p.id}>{p.path}</option>)}</select></label>
          <label>已保存的本地模型<select required value={draft.profile_id||""} onChange={e=>set("profile_id",e.target.value)}><option value="">选择模型</option>{data.profiles.map(p=><option key={p.id} value={p.id}>{p.label}</option>)}</select></label>
          <label className="scheduler-wide">授权文件或目录（相对路径，每行一个）<textarea
            defaultValue={program.read_paths?.join("\n")||draft.target_file} required
            onChange={e=>{set("target_file","");setProgram("read_paths",e.target.value.split("\n").map(s=>s.trim()).filter(Boolean));}}/></label>
          <label>报告目录（可选）<input value={program.report_dir??""} onChange={e=>setProgram("report_dir",e.target.value)} /></label>
          <label>实际结果校验标记（可选）<input value={draft.expected} onChange={e=>set("expected",e.target.value)} /></label>
          <label>已授权 Skills（逗号分隔，仅填写已启用名称）<input
            defaultValue={program.skills?.join(", ")??""} onChange={e=>setProgram("skills",e.target.value.split(",").map(s=>s.trim()).filter(Boolean))}/></label>
          <label>已授权只读 MCP 动作（逗号分隔）<input
            defaultValue={program.mcp_actions?.join(", ")??""} onChange={e=>setProgram("mcp_actions",e.target.value.split(",").map(s=>s.trim()).filter(Boolean))}/></label>
          <label><input type="checkbox" checked={!!program.include_git} onChange={e=>setProgram("include_git",e.target.checked)}/>读取近期提交与 Git 状态</label>
        </>}
        <label>规则<select value={draft.rule.type} onChange={e=>set("rule",{type:e.target.value,time:"09:00",days:[0],minutes:60,at:Date.now()+60_000})}>{Object.entries(labels).map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></label>
        <label>IANA 时区<input required value={draft.zone} onChange={e=>set("zone",e.target.value)} /></label>
        {["once","interval"].includes(draft.rule.type)?
          <label>开始时间（UTC）<input type="datetime-local" required value={Number.isFinite(draft.rule.at)?new Date(draft.rule.at!).toISOString().slice(0,16):""} onChange={e=>set("rule",{...draft.rule,at:Date.parse(e.target.value+"Z")})}/></label>:
          <label>本地时间<input type="time" required value={draft.rule.time||""} onChange={e=>set("rule",{...draft.rule,time:e.target.value})}/></label>}
        {draft.rule.type==="interval"&&<label>间隔（分钟）<input type="number" min="1" max="10080" required value={draft.rule.minutes} onChange={e=>set("rule",{...draft.rule,minutes:e.target.valueAsNumber})}/></label>}
        {draft.rule.type==="weekly"&&<fieldset className="scheduler-wide"><legend>星期</legend>{["一","二","三","四","五","六","日"].map((day,i)=><label key={day}><input type="checkbox" checked={(draft.rule.days??[]).includes(i)} onChange={e=>set("rule",{...draft.rule,days:e.target.checked?[...(draft.rule.days??[]),i]:(draft.rule.days??[]).filter(d=>d!==i)})}/>{day}</label>)}</fieldset>}
        {["daily","weekly","weekdays"].includes(draft.rule.type)&&<label className="scheduler-wide">排除日期（逗号分隔）<input key={draft.id??draft.title} defaultValue={(draft.rule.exclude??[]).join(", ")} onChange={e=>set("rule",{...draft.rule,exclude:e.target.value.split(",").map(s=>s.trim()).filter(Boolean)})}/></label>}
        <label>错过执行<select value={draft.missed} onChange={e=>set("missed",e.target.value)}><option value="skip">跳过</option><option value="coalesce">合并补一次</option></select></label>
        <label>超时（秒）<input type="number" min="5" max="900" required value={draft.timeout} onChange={e=>set("timeout",e.target.valueAsNumber)}/></label>
        <label>安全重试次数<input type="number" min="0" max="3" required value={draft.retries} onChange={e=>set("retries",e.target.valueAsNumber)}/></label>
        {draft.kind!=="reminder"&&<>
          <label>重叠执行<select value={program.overlap??"skip"} onChange={e=>setProgram("overlap",e.target.value as "skip"|"coalesce")}>
            <option value="skip">跳过本次</option><option value="coalesce">合并等待一次</option>
          </select></label>
          <label><input type="checkbox" checked={!!program.notify_success} onChange={e=>setProgram("notify_success",e.target.checked)}/>成功时通知</label>
          <label><input type="checkbox" checked={!!program.notify_failure} onChange={e=>setProgram("notify_failure",e.target.checked)}/>失败时通知</label>
        </>}
        <label><input type="checkbox" checked={draft.enabled} onChange={e=>set("enabled",e.target.checked)}/>启用</label>
        <div className="scheduler-row scheduler-wide"><button disabled={busy} type="submit">{draft.kind!=="reminder"&&draft.enabled?"授权并保存":"保存任务"}</button>
          <button type="button" onClick={()=>void act("preview",{task:draft})}>预览下次时间</button><button type="button" onClick={()=>edit(null)}>取消编辑</button>
          {preview!==null&&<output>{format(preview)}</output>}
        </div>
      </form>}
      <h3>任务</h3>
      <label>筛选<select value={filter} onChange={event=>setFilter(event.target.value)}>
        {Object.entries({all:"全部任务",reminder:"本地提醒",program:"本地程序",smart:"AI 智能任务",running:"运行中",paused:"已暂停",failed:"最近失败"}).map(([value,label])=><option key={value} value={value}>{label}</option>)}
      </select></label>
      {data.tasks.length===0&&<p>暂无定时任务。</p>}
      {data.tasks.filter(task=>{
        const last=data.runs.find(run=>run.task_id===task.id);
        return filter==="all"||filter===task.kind||(filter==="paused"&&!task.enabled)||
          (filter==="running"&&last?.state==="running")||(filter==="failed"&&last?.state==="failed");
      }).map(task=><article className="scheduler-item" key={task.id}>
        <strong>{task.title}</strong> <span>{task.kind==="smart"?"AI 智能任务":task.kind==="program"?"本地程序":"本地提醒"}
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
          {run.details.stdout&&<pre>{run.details.stdout}</pre>}{run.details.stderr&&<pre>{run.details.stderr}</pre>}
        </details>}
        <div className="scheduler-row">
          {active.has(run.state)&&<button disabled={busy} onClick={()=>void act("cancel",{id:run.id})}>取消运行</button>}
          {!active.has(run.state)&&data.tasks.some(task=>task.id===run.task_id)&&<button disabled={busy} onClick={()=>void act("run",{id:run.task_id})}>再次运行</button>}
          {run.code&&<button onClick={()=>void window.localAgent.copyText([run.id,run.code,states[run.state]].join("\n"))}>复制诊断</button>}
        </div>
      </article>)}
    </>}
  </Modal>;
}
