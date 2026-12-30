import {modelRole,budgetLabel,testStatus} from "../lib/uiLabels";
import {ExecutionSettings} from "./ExecutionSettings";
import {useEffect, useState} from "react";
import {Connection, ModelCatalog, ModelProfile, TaskConfig, connectionLabel, modelLabel, longTaskBudget, defaultModelOutput, codingOutputProfile, validateModelOutputLimits, MIN_MODEL_CONTEXT, MAX_MODEL_CONTEXT, MODEL_CONTEXT_PRESETS, MAX_MODEL_OUTPUT, MODEL_OUTPUT_PRESETS} from "../lib/modelCatalog";
import {ModelDiagnosticResult} from "./ModelDiagnosticResult";
import {ModelCapabilitySummary} from './ModelCapabilitySummary';
import {WorkflowSettings} from './WorkflowSettings';
import {ModelTransferSettings} from "./ModelTransferSettings";

export function ModelSettingsSection({threadId = "", running}: {threadId?: string; running: boolean}) {
  const [page,setPage]=useState("models");
  const [catalog, setCatalog] = useState<ModelCatalog | null>(null);
  const [config, setConfig] = useState<TaskConfig | null>(null);
  const [chatDefault,setChatDefault] = useState("");
  const [chatVision,setChatVision] = useState("");
  const [modelTests,setModelTests] = useState<Record<string,{vision?:string}>>({});
  const [selected, setSelected] = useState("");
  const [profileId, setProfileId] = useState("");
  const [removalPending, setRemovalPending] = useState(false);
  const [key, setKey] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [statuses, setStatuses] = useState<Record<string, string>>({});
  const [discovered, setDiscovered] = useState<string[]>([]);
  const [live, setLive] = useState(false);
  const [diagnosing, setDiagnosing] = useState(false);
  const [diagnostic, setDiagnostic] = useState<Record<string, unknown> | null>(null);
  const request = (op: string, payload: Record<string, unknown> = {}) => window.localAgent.taskRequest(threadId, op, payload);
  useEffect(() => {
    let alive = true;
    void request("task.catalog.get").then(event => {
      if (!alive) return;
      const next = event.payload?.catalog as ModelCatalog;
      setCatalog(next); setConfig(event.payload?.config as TaskConfig); setSelected(next.connections[0]?.connection_id ?? "");setProfileId(next.profiles.find(p=>p.connection_id===next.connections[0]?.connection_id)?.model_profile_id??"");
      setRemovalPending(false);
      setChatDefault(String(event.payload?.chat_default ?? "")); setChatVision(String(event.payload?.chat_vision ?? ""));
      setModelTests(event.payload?.model_tests as typeof modelTests ?? {});
    }).catch(cause => {if (alive) setError(String(cause));});
    return () => {alive = false;};
  }, [threadId]);
  const action = async (work: () => Promise<void>) => {
    setBusy(true); setError(""); setMessage("");
    try {await work();} catch (cause) {setError(String(cause));} finally {setBusy(false);}
  };
  useEffect(()=>{setLive(false);setDiagnostic(null);},[profileId,selected]);
  if (!catalog || !config) return <div role="status">{error || "正在加载模型连接…"}</div>;
  const connection = catalog.connections.find(c => c.connection_id === selected);
  const profile = catalog.profiles.find(p => p.model_profile_id === profileId);
  const profileConnection = catalog.connections.find(c => c.connection_id === profile?.connection_id);
  const editConnection = (patch: Partial<Connection>) => setCatalog({...catalog, connections:catalog.connections.map(c => c.connection_id === selected ? {...c, ...patch} : c)});
  const editProfile = (patch: Partial<ModelProfile>) => setCatalog({...catalog, profiles:catalog.profiles.map(p => p.model_profile_id === profileId ? {...p, ...patch} : p)});
  const addModel = (name = "new-model") => {
    if (!connection) return;
    if (catalog.profiles.some(p => p.connection_id === selected && p.model_id === name)) {setError("当前连接中已存在此模型。"); return;}
    const p: ModelProfile = {model_profile_id:crypto.randomUUID(), connection_id:selected, model_id:name, display_name:name, max_output_tokens:defaultModelOutput(connection.provider_type), context_window:null, temperature:null, pricing:null, tool_mode:"auto"};
    setCatalog({...catalog, profiles:[...catalog.profiles, p]}); setProfileId(p.model_profile_id);
  };
  const bound = (id: string) => id === chatDefault || id === chatVision || id === config.vision_profile_id
    || Object.values(config.roles).some(p => p.model_profile_id === id);
  const saveCatalog = async (next = catalog) => {
    validateModelOutputLimits(next);
    const {payload} = await request("task.catalog.update", {catalog:next, config, chat_default:chatDefault, chat_vision:chatVision});
    setCatalog(payload?.catalog as ModelCatalog);
    setConfig(payload?.config as TaskConfig);
    setRemovalPending(false);
  };
  return <div className="settings-section model-settings">
    <h2>模型与连接</h2><p>在此管理 Ollama、在线 API 连接、模型和默认用途。已开始的任务沿用原配置。</p>
    {error ? <p className="error-banner" role="alert">{error}</p> : null}
    {message ? <p role="status">{message}</p> : null}
    <div className="pref-tabs">
      {Object.entries({models:"连接与模型",roles:"默认用途",limits:"策略与预算",tests:"连接诊断",transfer:"导入与导出"}).map(([key,label])=>
        <button disabled={busy||diagnosing} key={key} aria-pressed={page===key} onClick={()=>setPage(key)}>{label}</button>)}
    </div>
    {page==="transfer"&&<fieldset disabled={busy || running || diagnosing}>
      <ModelTransferSettings catalog={catalog} request={request} onImported={result=>{
        const next=result.catalog as ModelCatalog;
        setCatalog(next);setConfig(result.config as TaskConfig);
        setRemovalPending(false);
        setChatDefault(String(result.chat_default??""));setChatVision(String(result.chat_vision??""));
        setSelected(next.connections.at(-1)?.connection_id??"");setProfileId("");setKey("");setDiscovered([]);
      }}/>
    </fieldset>}
    <fieldset className="model-pages" disabled={busy || running || diagnosing} hidden={page==="transfer"||page==="tests"}>
      <section hidden={page!=="models"}>
      <h3>服务连接</h3>
      <div className="model-settings-grid model-settings-connection-grid"><label className="settings-field">当前连接<select aria-label="Model connection" value={selected} onChange={e => {setSelected(e.target.value);setProfileId(catalog.profiles.find(p=>p.connection_id===e.target.value)?.model_profile_id??""); setKey(""); setDiscovered([]);}}>{catalog.connections.map(c => <option key={c.connection_id} value={c.connection_id}>{connectionLabel(c)}</option>)}</select></label>
      <button onClick={() => {const c: Connection = {connection_id:crypto.randomUUID(), display_name:"新连接", provider_type:"ollama", base_url:"http://127.0.0.1:11434", credential_reference:null, enabled:true}; setCatalog({...catalog, connections:[...catalog.connections,c]}); setSelected(c.connection_id);setProfileId(""); setKey(""); setDiscovered([]);}}>添加连接</button>
      </div>
      {connection ? <div className="model-settings-grid">
        <label className="settings-field">连接名称<input aria-label="Connection name" value={connection.display_name} onChange={e => editConnection({display_name:e.target.value})} /></label>
        <label className="settings-field">服务类型<select aria-label="Connection provider type" value={connection.provider_type} onChange={e => editConnection({provider_type:e.target.value as Connection["provider_type"]})}><option value="ollama">Ollama（本地或局域网）</option><option value="openai_compatible">兼容 OpenAI 的接口</option></select></label>
        <label className="settings-field">服务地址<input aria-label="Connection base URL" value={connection.base_url} onChange={e => editConnection({base_url:e.target.value})} /></label>
        <label><input type="checkbox" checked={connection.enabled} onChange={e => editConnection({enabled:e.target.checked})} />启用连接</label>
        {connection.provider_type === "openai_compatible" ? <>
          <label className="settings-field">连接密钥<input aria-label="Connection API key" type="password" autoComplete="off" value={key} onChange={e => setKey(e.target.value)} /></label>
          <p>{connection.credential_reference?"已有密钥引用":"尚未关联密钥"}。密钥由系统保护，保护不可用时仅保存在会话内存中。</p>
          <button onClick={() => void action(async () => {if(!key&&!window.confirm("确定清除此连接的密钥？"))return;validateModelOutputLimits(catalog); const result = await request("task.credential.set", {connection_id:selected, api_key:key}); const next = {...catalog, connections:catalog.connections.map(c => c.connection_id === selected ? {...c, credential_reference:key ? "connection-" + selected : null} : c)}; await saveCatalog(next); setKey(""); setMessage("连接密钥已更新"+(result.payload?.mode==="session_only"?"，仅当前会话有效":""));})}>{key?"保存连接密钥":"清除连接密钥"}</button>
        </> : null}
        <button onClick={() => void action(async () => {
          // Save first so the tested endpoint is exactly the one displayed.
          await saveCatalog();
          const result = await request("task.connection.test", {connection_id:selected});
          const payload = result.payload ?? {};
          setStatuses(s => ({...s, [selected]:payload.online ? "已连接" : "不可用"}));
          setDiscovered(((payload.models ?? []) as Array<{name: string}>).map(m => m.name));
          setMessage(payload.online?"已获取模型列表，具体能力请在连接诊断中测试。":"未能连接到此服务。");
        })}>获取模型列表</button>
        <button type="button" onClick={() => {
          if (catalog.profiles.some(p => p.connection_id === selected)) {setError("请先移除此连接下的模型配置，再移除连接。"); return;}
          setCatalog({...catalog, connections:catalog.connections.filter(c => c.connection_id !== selected)});
          setSelected(""); setKey(""); setDiscovered([]); setError(""); setMessage(""); setRemovalPending(true);
        }}>删除连接</button>
        {discovered.map(name => <button key={name} onClick={() => addModel(name)}>添加模型 · {name}</button>)}
      </div> : null}
      <h3>模型配置</h3>
      <p>已配置 {catalog.profiles.length} 个模型。切换模型会同时选中对应的服务连接。</p>
      <label className="settings-field">编辑模型<select aria-label="Edit model profile" value={profileId} onChange={e => {
        setProfileId(e.target.value);
        const next=catalog.profiles.find(p=>p.model_profile_id===e.target.value);
        if(next&&next.connection_id!==selected){setSelected(next.connection_id);setDiscovered([]);setKey("");}
      }}><option value="">请选择模型</option>{catalog.profiles.map(p => <option key={p.model_profile_id} value={p.model_profile_id}>{modelLabel(catalog,p)}</option>)}</select></label>
      <button disabled={!connection} onClick={() => addModel()}>手动添加模型</button>
      {profile ? <div className="model-settings-grid">
        <label className="settings-field">模型标识<input aria-label="Profile model ID" value={profile.model_id} onChange={e => editProfile({model_id:e.target.value})} /></label>
        <label className="settings-field">显示名称<input aria-label="Profile display name" value={profile.display_name} onChange={e => editProfile({display_name:e.target.value})} /></label>
        <label className="settings-field">上下文容量
          <select aria-label="Profile context preset" value={profile.context_window == null ? "default" : MODEL_CONTEXT_PRESETS.some(v=>v===profile.context_window) ? String(profile.context_window) : "custom"} onChange={e=>{
            const value=e.target.value;
            if(value==="custom"){editProfile({context_window:profile.context_window!=null&&!MODEL_CONTEXT_PRESETS.some(v=>v===profile.context_window)?profile.context_window:32769});return;}
            editProfile({context_window:value==="default"?null:Number(value)});
          }}>
            <option value="default">默认配置</option>
            {MODEL_CONTEXT_PRESETS.map(v=><option key={v} value={v}>{v===1000000?"1M (1,000,000)":v===1048576?"1 Mi (1,048,576)":v/1024+"K ("+v.toLocaleString()+")"}</option>)}
            <option value="custom">自定义</option>
          </select>
          <input aria-label="Profile context window" type="number" min={MIN_MODEL_CONTEXT} max={MAX_MODEL_CONTEXT} step={1} placeholder="默认配置" value={profile.context_window ?? ""} onChange={e => editProfile({context_window:e.target.value ? Number(e.target.value) : null})} />
          <small>按当前模型独立保存；可直接输入 Token 数量。请勿超过服务端实际支持的容量。本地模型还受显存限制。</small>
        </label>
        <label className="settings-field">单次输出 Token 上限<input aria-label="Profile output limit" type="number" min={64} max={Math.min(MAX_MODEL_OUTPUT, (profile.context_window ?? (MAX_MODEL_OUTPUT+1))-1)} step={1} list="model-output-presets"
          placeholder={profileConnection?.provider_type === 'ollama' ? "自动（OpenCode 按上下文计算）" : undefined}
          value={profile.max_output_tokens ?? (profileConnection?.provider_type === 'ollama' ? "" : 1024)}
          onChange={e => editProfile({max_output_tokens:e.target.value ? Number(e.target.value) : profileConnection?.provider_type === 'ollama' ? null : 1024})} /></label>
        <datalist id="model-output-presets">{MODEL_OUTPUT_PRESETS.filter(v=>profile.context_window==null||v<profile.context_window).map(v=><option key={v} value={v}/>)}</datalist>
        <small>这是单次响应的输出上限，与 任务累计 Token 预算不同。过小可能截断工具参数或最终报告；请按模型实际能力配置。</small>
        {profileConnection?.provider_type === 'openai_compatible' ? <button onClick={() => editProfile(codingOutputProfile(profile))}>使用编程输出预设</button> : null}
        <label className="settings-field">采样温度<input aria-label="Profile temperature" type="number" step="0.1" value={profile.temperature ?? ""} onChange={e => editProfile({temperature:e.target.value ? Number(e.target.value) : null})} /></label>
        {profileConnection?.provider_type==="ollama"&&<label className="settings-field">思考模式
          <select value={profile.ollama_thinking??"auto"} onChange={e=>editProfile({ollama_thinking:e.currentTarget.value as ModelProfile["ollama_thinking"]})}>
            <option value="auto">自动</option><option value="on">开启</option><option value="off">关闭</option>
          </select>
          <small>仅在确认模型支持 Ollama 的 reasoning_effort 参数后设置开启或关闭。自动使用提供商默认行为。</small>
        </label>}
        <label className="settings-field">工具兼容方式<select value={profile.tool_mode ?? "auto"} onChange={e => editProfile({tool_mode:e.target.value})}><option value="auto">自动</option><option value="native">原生工具</option><option value="json">兼容 JSON</option></select></label>
        <label className="settings-field"><span>允许图片输入</span><input aria-label="Profile supports vision" type="checkbox" checked={profile.supports_vision ?? false} onChange={e => editProfile({supports_vision:e.target.checked})} /><small>仅为支持图像的模型启用。勾选后，手动 OpenCode 执行将允许模型接收图片（不代表视觉测试已通过），仍遵守图片发送策略。在线模型服务可能收到图像。</small></label>
        {(["input_price", "output_price"] as const).map(k => <label className="settings-field" key={k}>{k==="input_price"?"输入":"输出"}单价（每百万 Token）<input aria-label={"Profile " + k} type="number" step="0.01" value={profile.pricing?.[k] ?? ""} onChange={e => editProfile({pricing:{...profile.pricing, [k]:e.target.value ? Number(e.target.value) : undefined}})} /></label>)}
        <button type="button" onClick={() => {
          if (bound(profileId)) {setError("此模型仍用于默认聊天、执行角色或视觉观察。请先在「默认用途」中切换对应设置，再移除模型。"); return;}
          setCatalog({...catalog, profiles:catalog.profiles.filter(p => p.model_profile_id !== profileId)});
          setProfileId(""); setError(""); setMessage(""); setRemovalPending(true);
        }}>删除模型配置</button>
      </div> : null}
      </section>
      <section hidden={page!=="roles"}>
      <h3>默认模型与用途</h3>
      <WorkflowSettings threadId={threadId} catalog={catalog}/>
      <p>聊天与任务可分别选用模型。单智能体只需设置执行模型。</p>
      <div className="model-settings-grid"><label className="settings-field">任务视觉观察模型<select aria-label="Default Task Vision Observer" value={config.vision_profile_id || ""} onChange={e=>setConfig({...config,vision_profile_id:e.target.value || null})}><option value="">使用执行模型或系统控件识别</option>{catalog.profiles.filter(p=>p.supports_vision).map(p=><option key={p.model_profile_id} value={p.model_profile_id}>{modelLabel(catalog,p)}</option>)}</select></label>
      <label className="settings-field">默认聊天模型<select aria-label="Default Chat profile" value={chatDefault} onChange={e=>setChatDefault(e.target.value)}><option value="">沿用原有默认值</option>{catalog.profiles.map(p=><option key={p.model_profile_id} value={p.model_profile_id}>{modelLabel(catalog,p)}</option>)}</select></label>
      <label className="settings-field">聊天视觉观察模型<select aria-label="Chat Vision Observer" value={chatVision} onChange={e=>setChatVision(e.target.value)}><option value="">使用聊天模型或系统控件识别</option>{catalog.profiles.filter(p=>p.supports_vision).map(p=><option key={p.model_profile_id} value={p.model_profile_id}>{modelLabel(catalog,p)}</option>)}</select></label>
      {Object.entries(config.roles).map(([role, binding]) => <label className="settings-field" key={role}>{modelRole[role]??role}模型<select aria-label={role + " profile"} value={binding.model_profile_id ?? ""} onChange={e => setConfig({...config, roles:{...config.roles, [role]:{...binding, model_profile_id:e.target.value}}})}><option value="">沿用原设置或未配置</option>{catalog.profiles.map(p => <option key={p.model_profile_id} value={p.model_profile_id}>{modelLabel(catalog,p)}</option>)}</select></label>)}
      </div>
      </section>
      <section hidden={page!=="limits"}>
      <h3>任务执行策略</h3>
      <label className="settings-field">自动验证级别<select aria-label="自动验证级别" value={config.verification_level || 'auto'} onChange={e=>setConfig({...config,verification_level:e.target.value})}>{[['auto','自动选择'],['basic','语法与配置'],['targeted','相关测试'],['full','完整回归'],['manual','需要人工验收'],['none','不执行（结果标为未验证）']].map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></label>
      <select aria-label="Default execution policy" value={config.strategy} onChange={e => setConfig({...config, strategy:e.target.value})}><option value="single-agent">单智能体（在线）</option><option value="local-first">本地优先</option><option value="local-only">仅本地</option><option value="api-only">仅在线</option></select>
      <p>单智能体只需一个在线执行模型。仅本地和仅在线会拒绝不兼容的绑定，不会静默切换。</p>
      <h3>用量与时限</h3>
      <p>默认策略下，手动在线任务只统计累计 Token。选择自定义预算后才按正数 Token 额度拦截，费用和请求次数仍分别生效。</p>
      <button onClick={() => setConfig(longTaskBudget(config))}>填入长任务预算</button>
      <p>长任务额度：每任务至少 200 次 API、1,000 万 Token、2 小时；全局至少 2,000 次、1 亿 Token。可能增加费用。保存后用于新任务；保留费用上限、重试和停止保护。</p>
      <p>将请求次数设为 0 会禁用在线请求。全局预算包括重启前的任务。已启动的任务沿用原配置。</p>
      <div className="model-settings-grid">{Object.entries(config.budget).map(([k,v]) => <label className="settings-field" key={k}>{budgetLabel[k]??k}<input aria-label={"Default " + k} type="number" min="0" value={v ?? ""} onChange={e => setConfig({...config, budget:{...config.budget, [k]:e.target.value ? Number(e.target.value) : null}})} /></label>)}
      </div>
      <p>请求会预留用量，失败后仍保留预留值。费用上限需要先填写单价，实际结算以服务商为准。</p>
      </section>
      <div className="model-settings-save-bar">
        <span className="model-settings-save-note" role="status">{removalPending
          ? "删除尚未保存。请点击 保存模型配置；关闭设置会放弃本次删除。"
          : "修改仅对后续任务生效。"}</span>
        <button type="button" onClick={() => void action(async () => {
          await saveCatalog();
          if (removalPending) {setMessage("删除已保存。"); return;}
          if (connection?.provider_type === "openai_compatible" && connection.enabled) {
            try {
              const tested = await request("task.connection.test", {connection_id:connection.connection_id});
              if (tested.payload?.online !== true) throw new Error("API 连接当前不可用");
              setStatuses(previous => ({...previous, [connection.connection_id]:"已连接"}));
              setMessage("模型配置已保存，API连接验证完成；运行任务快照不变。");
            } catch (error) {
              setMessage("模型配置已保存，连接验证失败。");
              setError(String(error));
            }
          } else setMessage("模型配置已保存，运行任务快照不变；未自动探测本地服务。");
        })}>保存模型配置</button>
      </div>
    </fieldset>
    {page==="limits"&&<ExecutionSettings/>}
    <section hidden={page!=="tests"} aria-label="Model connection diagnostics">
      <label className="settings-field">选择已保存的模型<select disabled={diagnosing} value={profileId} onChange={event=>{
        const next=catalog.profiles.find(p=>p.model_profile_id===event.target.value);
        setProfileId(event.target.value);
        if(next&&next.connection_id!==selected){setSelected(next.connection_id);setKey("");setDiscovered([]);}
      }}>
        <option value="">选择模型</option>
        {catalog.profiles.map(p=><option key={p.model_profile_id} value={p.model_profile_id}>{modelLabel(catalog,p)}</option>)}
      </select></label>
      {profile&&<p>服务状态 · {statuses[selected]||"本次尚未检测"}　图片输入 · {profile.supports_vision?"已声明":"未启用"}　视觉实测 · {testStatus(modelTests[profileId]?.vision)}</p>}
      <h3>连接诊断</h3>
      <p>请选择已保存的模型。默认仅检查配置，不发送请求。视觉能力标记是声明，实测结果单独显示。</p>
      <label><input aria-label="Enable Live Test" type="checkbox" checked={live} disabled={diagnosing} onChange={e => setLive(e.target.checked)} />启用真实测试，授权付费请求，最多 3 次、1 张合成图片；不上传桌面。每次最长 60 秒，无自动重试。</label>
      {[false,true].map(vision => <button key={String(vision)} disabled={diagnosing || running || !profile || profile.connection_id !== selected} onClick={() => {
        setDiagnosing(true); setDiagnostic(null); setError("");
        void (async () => {
          const saved = (await request("task.catalog.get")).payload?.catalog as ModelCatalog;
          if (JSON.stringify(saved.profiles.find(p => p.model_profile_id === profileId)) !== JSON.stringify(profile) || JSON.stringify(saved.connections.find(c => c.connection_id === selected)) !== JSON.stringify(connection)) throw new Error("请先保存修改的模型配置，再进行测试。");
          const event = await request("task.model.diagnostic", {connection_id:selected, model_profile_id:profileId, live, vision});
          setDiagnostic(event.payload ?? {});
        })().catch(cause => setError(String(cause))).finally(() => setDiagnosing(false));
      }}>{vision ? "测试视觉" : "测试连接"}</button>)}
      {diagnosing ? <><span role="status">正在诊断…</span><button onClick={() => void request("task.model.diagnostic.cancel", {connection_id:selected})}>停止诊断</button></> : null}
      <ModelCapabilitySummary/>
      {diagnostic ? <ModelDiagnosticResult report={diagnostic} /> : null}
    </section>
  </div>;
}
