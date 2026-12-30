import {UpdateSettings} from './UpdateSettings';
import {OpenCodeUpdateSettings} from './OpenCodeUpdateSettings';
import { SkillsSettingsSection } from "./SkillsSettingsSection";
import { WebsiteCredentialSettings } from "./WebsiteCredentialSettings";
import { MCPSettingsSection } from "./MCPSettingsSection";
import { ModelSettingsSection } from "./ModelSettingsSection";
import { VisionSettings } from "./VisionSettings";
import { NetworkSettings } from "./NetworkSettings";
import { useEffect, useMemo, useState } from "react";

type PermissionMode = "read_only" | "workspace" | "full_access";

type RuntimeSettings = {
  provider: "ollama" | "openai_compatible";
  ollama_base_url: string;
  ollama_model: string;
  ollama_context_window: number;
  ollama_temperature: number;
  openai_base_url: string;
  openai_model: string;
  openai_context_window: number;
  openai_temperature: number;
  context_reserved_output_tokens: number;
  max_model_steps: number;
  max_tool_calls: number;
  max_blocked_repeats: number;
  max_consecutive_tool_failures: number;
  model_retry_attempts: number;
  api_key_configured?: boolean;
};

type SecretStatus = {
  configured: boolean;
  stored: boolean;
  mode: "os_protected" | "session_only" | "environment" | "none";
};

type PromptRule = {
  scope: "global" | "project" | "thread";
  scope_id?: string | null;
  content: string;
  enabled: boolean;
  updated_at?: string;
};

type PromptRulesPayload = {
  global?: PromptRule | null;
  project?: PromptRule | null;
  thread?: PromptRule | null;
};

type Tab =
  | "credentials"
  | "about"
  | "general"
  | "network"
  | "models"
  | "agent"
  | "context"
  | "skills"
  | "mcp"
  | "prompt_rules"
  | "safety";

type Props = {
  initialTab?:Tab;
  theme:string;onTheme:(theme:string)=>void;
  projectId?: string;
  threadId?: string;
  permissionMode: PermissionMode;
  running: boolean;
  agentReady: boolean;
  onClose: () => void;
  onProviderChanged: (event: AgentEnvelope) => void;
  onPermissionChanged: (mode: PermissionMode) => void;
};

const tabs: Array<{ id: Tab; label: string }> = [
  { id: "general", label: "常规" },
  { id: "network", label: "网络与代理" },
  { id: "models", label: "模型与连接" },
  { id: "agent", label: "智能体" },
  { id: "context", label: "上下文" },
  { id: "skills", label: "技能管理" },
  { id: "credentials", label: "凭据管理" },
  { id: "mcp", label: "MCP 工具" },
  { id: "prompt_rules", label: "提示词规则" },
  { id: "safety", label: "权限与安全" },
  { id: "about", label: "关于" }
];

function numberValue(value: string, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function readSettings(event: AgentEnvelope): RuntimeSettings | null {
  const payload = event.payload;
  if (!payload || typeof payload.provider !== "string") {
    return null;
  }
  return payload as unknown as RuntimeSettings;
}

function readRules(event: AgentEnvelope): PromptRulesPayload {
  const payload = event.payload ?? {};
  return {
    global:
      payload.global && typeof payload.global === "object"
        ? (payload.global as PromptRule)
        : null,
    project:
      payload.project && typeof payload.project === "object"
        ? (payload.project as PromptRule)
        : null,
    thread:
      payload.thread && typeof payload.thread === "object"
        ? (payload.thread as PromptRule)
        : null
  };
}

function secretLabel(secret: SecretStatus | null): string {
  if (!secret?.configured) {
    return "未配置";
  }
  if (secret.mode === "os_protected") {
    return "系统加密保护";
  }
  if (secret.mode === "environment") {
    return "来自环境变量";
  }
  return "仅当前会话";
}

export function SettingsPanel({
  initialTab,
  theme,onTheme,
  projectId,
  threadId,
  permissionMode,
  running,
  agentReady,
  onClose,
  onProviderChanged,
  onPermissionChanged
}: Props) {
  const [ruleScope,setRuleScope]=useState<"global"|"project"|"thread">("global");
  const [tab, setTab] = useState<Tab>(initialTab??"general");
  const [settings, setSettings] = useState<RuntimeSettings | null>(null);
  const [secret, setSecret] = useState<SecretStatus | null>(null);
  const [apiKeyInput, setApiKeyInput] = useState("");
  const [secretAction, setSecretAction] =
    useState<"keep" | "set" | "clear">("keep");
  const [rules, setRules] = useState<PromptRulesPayload>({});
  const [ruleDrafts, setRuleDrafts] = useState<Record<string, string>>({
    global: "",
    project: "",
    thread: ""
  });
  const [ruleEnabled, setRuleEnabled] = useState<Record<string, boolean>>({
    global: true,
    project: true,
    thread: true
  });
  const [busy, setBusy] = useState(false);
  const [backupBusy, setBackupBusy] = useState(false);
  const [backupMessage, setBackupMessage] = useState("");
  const [backupError, setBackupError] = useState("");
  const [permissionScope,setPermissionScope]=useState("global");
  const [permissionTask,setPermissionTask]=useState("");
  const [authorization,setAuthorization]=useState<{global:string;projects:Record<string,string>;tasks:Record<string,string>}|null>(null);
  useEffect(()=>{if(window.localAgent.getPermission)void window.localAgent.getPermission().then(event=>{setAuthorization(event.payload?.authorization as typeof authorization);setPermissionTask(String(event.payload?.task_key||''));}).catch(()=>{});},[projectId,threadId]);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // v2.0.0 RC2: OpenCode gate switch removed; OpenCode is always the formal engine.

  async function backupData() {
    setBackupBusy(true);
    setBackupMessage("");
    setBackupError("");
    try {
      const {payload} = await window.localAgent.backupData();
      if (typeof payload?.path !== "string") throw new Error("无法确认备份文件位置");
      setBackupMessage("备份已保存到 " + payload.path);
    } catch (cause) {
      setBackupError(String(cause));
    } finally {
      setBackupBusy(false);
    }
  }

  const loadRules = async () => {
    try {
      const event = await window.localAgent.getPromptRules(threadId);
      const next = readRules(event);
      setRules(next);
      setRuleDrafts({
        global: next.global?.content ?? "",
        project: next.project?.content ?? "",
        thread: next.thread?.content ?? ""
      });
      setRuleEnabled({
        global: next.global?.enabled ?? true,
        project: next.project?.enabled ?? true,
        thread: next.thread?.enabled ?? true
      });
    } catch (nextError) {
      setError(String(nextError));
    }
  };

  useEffect(() => {
    if (!agentReady) return;
    let active = true;
    const load = async () => {
      setError(null);
      try {
        const result = await window.localAgent.getSettings();
        if (!active) {
          return;
        }
        const next = readSettings(result.event);
        if (next) {
          setSettings(next);
        }
        setSecret(result.secret);
      } catch (nextError) {
        if (active) {
          setError(String(nextError));
        }
      }
    };
    void load();
    return () => {
      active = false;
    };
  }, [agentReady]);

  useEffect(() => {
    if (agentReady) void loadRules();
  }, [agentReady, projectId, threadId]);

  const activeContextWindow = useMemo(() => {
    if (!settings) {
      return 0;
    }
    return settings.provider === "ollama"
      ? settings.ollama_context_window
      : settings.openai_context_window;
  }, [settings]);

  const update = <K extends keyof RuntimeSettings>(
    key: K,
    value: RuntimeSettings[K]
  ) => {
    setSettings((current) =>
      current ? { ...current, [key]: value } : current
    );
    setMessage(null);
  };

  const save = async () => {
    if (!settings || running) {
      return;
    }
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const payload: Record<string, unknown> = { ...settings };
      delete payload.api_key_configured;
      const result = await window.localAgent.applySettings(payload, {
        action: secretAction,
        value: secretAction === "set" ? apiKeyInput : undefined
      });
      const next = readSettings(result.event);
      if (next) {
        setSettings(next);
      }
      setSecret(result.secret);
      setApiKeyInput("");
      setSecretAction("keep");
      onProviderChanged(result.provider);
      setMessage("设置已保存并生效。");
    } catch (nextError) {
      setError(String(nextError));
    } finally {
      setBusy(false);
    }
  };

  const reset = async () => {
    if (running) {
      return;
    }
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const result = await window.localAgent.resetSettings();
      const next = readSettings(result.event);
      if (next) {
        setSettings(next);
      }
      setSecret(result.secret);
      setApiKeyInput("");
      setSecretAction("keep");
      onProviderChanged(result.provider);
      setMessage("已恢复默认运行设置。");
    } catch (nextError) {
      setError(String(nextError));
    } finally {
      setBusy(false);
    }
  };

  const saveRule = async (
    scope: "global" | "project" | "thread"
  ) => {
    if (running) {
      return;
    }
    const content = ruleDrafts[scope].trim();
    if (!content) {
      setError("规则不能为空，请使用重置按钮删除。");
      return;
    }
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      await window.localAgent.setPromptRule(
        scope,
        content,
        ruleEnabled[scope],
        projectId,
        threadId
      );
      await loadRules();
      setMessage("提示词规则已保存");
    } catch (nextError) {
      setError(String(nextError));
    } finally {
      setBusy(false);
    }
  };

  const resetRule = async (
    scope: "global" | "project" | "thread"
  ) => {
    if (running) {
      return;
    }
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      await window.localAgent.resetPromptRule(
        scope,
        projectId,
        threadId
      );
      await loadRules();
      setMessage("提示词规则已重置");
    } catch (nextError) {
      setError(String(nextError));
    } finally {
      setBusy(false);
    }
  };

  const changePermission = async (mode: PermissionMode | "inherit") => {
    setBusy(true);
    setError(null);
    try {
      const event = await window.localAgent.setPermission(mode,{scope:permissionScope,target:permissionScope==="project"?projectId:permissionScope==="task"?permissionTask:undefined});
      setAuthorization(event.payload?.authorization as typeof authorization);
      if(permissionScope==='task'&&event.payload?.canonical_target)setPermissionTask(String(event.payload.canonical_target));
      const next = event.payload?.mode;
      if (
        next === "read_only" ||
        next === "workspace" ||
        next === "full_access"
      ) {
        onPermissionChanged(next);
      }
      setMessage("权限已更新，新操作立即按有效授权检查。");
    } catch (nextError) {
      setError(String(nextError));
    } finally {
      setBusy(false);
    }
  };

  const renderRule = (
    scope: "global" | "project" | "thread",
    title: string,
    disabled: boolean
  ) => (
    <div className="settings-rule-card">
      <div className="settings-rule-header">
        <div>
          <strong>{title}</strong>
          <span>
            {rules[scope]
              ? rules[scope]?.enabled
                ? "已启用"
                : "已禁用"
              : "未配置"}
          </span>
        </div>
        <label className="settings-toggle">
          <input
            type="checkbox"
            checked={ruleEnabled[scope]}
            disabled={disabled || busy || running}
            onChange={(event) =>
              setRuleEnabled((current) => ({
                ...current,
                [scope]: event.target.checked
              }))
            }
          />
          启用
        </label>
      </div>
      <textarea
        value={ruleDrafts[scope]}
        disabled={disabled || busy || running}
        placeholder={
          disabled
            ? "请先打开工程或会话。"
            : "填写适用于此范围的指令…"
        }
        onChange={(event) =>
          setRuleDrafts((current) => ({
            ...current,
            [scope]: event.target.value
          }))
        }
      />
      <div className="settings-inline-actions">
        <button
          type="button"
          disabled={disabled || busy || running}
          onClick={() => void saveRule(scope)}
        >
          保存规则
        </button>
        <button
          type="button"
          className="settings-secondary"
          disabled={disabled || busy || running || !rules[scope]}
          onClick={() => {if(window.confirm("确认重置此范围的提示词规则？"))void resetRule(scope);}}
        >
          重置
        </button>
      </div>
    </div>
  );

  if (!settings) {
    return (
      <section className="settings-panel">
        <div className="settings-loading">
          {error ?? "加载设置中…"}
        </div>
      </section>
    );
  }

  return (
    <section className="settings-panel">
      <header className="settings-header">
        <div>
          <h1>设置</h1>
        </div>
        <button type="button" onClick={onClose}>
          关闭
        </button>
      </header>

      <div className="settings-body">
        <nav className="settings-nav">
          {tabs.map((item) => (
            <button
              key={item.id}
              type="button"
              className={tab === item.id ? "active" : ""}
              onClick={() => {setTab(item.id);setError(null);setMessage(null);}}
            >
              {item.label}
            </button>
          ))}
        </nav>

        <div className="settings-content" key={tab}>
          {error ? <div className="error-banner">{error}</div> : null}
          {message ? <div className="settings-success">{message}</div> : null}
          {running ? (
            <div className="settings-warning">
              请先停止当前任务，再修改运行设置。
            </div>
          ) : null}

          {tab === "general" ? (
            <div className="settings-section">
              <h2>常规</h2>
              <p>调整桌面外观，查看当前配置与本机存储状态。</p>
              <section className="pref-group appearance">
                <h3>外观</h3>
                <div className="theme-options">
                  {["light","dark"].map(mode=><button key={mode} className={"theme-option "+mode} aria-pressed={theme===mode}
                    onClick={()=>onTheme(mode)}><span aria-hidden="true"/>{mode==="light"?"浅色":"深色"}</button>)}
                </div>
              </section>
              <div className="settings-summary-grid">
                <div>
                  <span>默认服务</span>
                  <strong>{settings.provider==="ollama"?"Ollama":"兼容 API"}</strong>
                </div>
                <div>
                  <span>上下文容量</span>
                  <strong>{activeContextWindow.toLocaleString()}</strong>
                </div>
                <div>
                  <span>密钥存储</span>
                  <strong>{secretLabel(secret)}</strong>
                </div>
                <div>
                  <span>工作区</span>
                  <strong>{projectId ? "已打开" : "未打开"}</strong>
                </div>
              </div>
              <div className="pref-group"><VisionSettings/></div>
              <div className="settings-bottom-actions">
                <button type="button" className="settings-secondary" disabled={busy || running}
                  onClick={()=>{if(window.confirm("确认将运行设置恢复为默认值？"))void reset();}}>恢复默认运行设置</button>
              </div>
            </div>
          ) : null}

          {tab === "about" && <div className="settings-section about-settings">
            <h2>关于</h2>
            <UpdateSettings/>
            <div className="about-support-grid">
              <OpenCodeUpdateSettings/>
              <section className="about-card" aria-labelledby="application-data-title">
                <h3 id="application-data-title">应用数据</h3>
                <p>将项目、会话和设置所在的数据库备份到本机。</p>
                <div className="about-actions">
                  <button type="button" disabled={backupBusy || !agentReady} onClick={()=>void backupData()}>
                    {backupBusy ? "正在备份…" : "备份应用数据"}
                  </button>
                </div>
                {backupMessage && <p role="status">{backupMessage}</p>}
                {backupError && <p role="alert">{backupError}</p>}
              </section>
            </div>
          </div>}
          {tab === "network" ? <NetworkSettings projectId={projectId}/> : null}

          {tab === "agent" ? (
            <div className="settings-section">
              <h2>智能体</h2>
              <p>设置执行步数、工具调用和失败重试的上限。</p>
              <div className="pref-group pref-preset">
              <div><h3>长任务预设</h3><p>模型步数至少 100 步，工具调用至少 512 次。保存后生效，保留失败保护。</p></div>
              <button disabled={busy || running} onClick={() => setSettings({...settings,
                max_model_steps:Math.max(settings.max_model_steps,100),
                max_tool_calls:Math.max(settings.max_tool_calls,512)})}>填入长任务预设</button></div>
              <div className="settings-field-row">
                <label className="settings-field">
                  <span>每个执行段的模型步数</span>
                  <input
                    type="number"
                    min={1}
                    max={128}
                    value={settings.max_model_steps}
                    disabled={busy || running}
                    onChange={(event) =>
                      update(
                        "max_model_steps",
                        numberValue(event.target.value, settings.max_model_steps)
                      )
                    }
                  />
                </label>
                <label className="settings-field">
                  <span>工具调用上限</span>
                  <input
                    type="number"
                    min={1}
                    max={512}
                    value={settings.max_tool_calls}
                    disabled={busy || running}
                    onChange={(event) =>
                      update(
                        "max_tool_calls",
                        numberValue(event.target.value, settings.max_tool_calls)
                      )
                    }
                  />
                </label>
              </div>
              <div className="settings-field-row">
                <label className="settings-field">
                  <span>重复拦截上限</span>
                  <input
                    type="number"
                    min={1}
                    max={20}
                    value={settings.max_blocked_repeats}
                    disabled={busy || running}
                    onChange={(event) =>
                      update(
                        "max_blocked_repeats",
                        numberValue(
                          event.target.value,
                          settings.max_blocked_repeats
                        )
                      )
                    }
                  />
                </label>
                <label className="settings-field">
                  <span>连续失败上限</span>
                  <input
                    type="number"
                    min={1}
                    max={50}
                    value={settings.max_consecutive_tool_failures}
                    disabled={busy || running}
                    onChange={(event) =>
                      update(
                        "max_consecutive_tool_failures",
                        numberValue(
                          event.target.value,
                          settings.max_consecutive_tool_failures
                        )
                      )
                    }
                  />
                </label>
              </div>
              <label className="settings-field">
                <span>模型请求重试次数</span>
                <input
                  type="number"
                  min={1}
                  max={5}
                  value={settings.model_retry_attempts}
                  disabled={busy || running}
                  onChange={(event) =>
                    update(
                      "model_retry_attempts",
                      numberValue(
                        event.target.value,
                        settings.model_retry_attempts
                      )
                    )
                  }
                />
              </label>
            </div>
          ) : null}

          {tab === "context" ? (
            <div className="settings-section">
              <h2>上下文</h2>
              <p>
                为模型的回答预留空间，其余容量用于系统规则、近期对话和工具返回。
              </p>
              <label className="settings-field">
                <span>预留输出长度（Token）</span>
                <input
                  type="number"
                  min={256}
                  max={65536}
                  value={settings.context_reserved_output_tokens}
                  disabled={busy || running}
                  onChange={(event) =>
                    update(
                      "context_reserved_output_tokens",
                      numberValue(
                        event.target.value,
                        settings.context_reserved_output_tokens
                      )
                    )
                  }
                />
                <small>
                  当前上下文容量 {activeContextWindow.toLocaleString()}
                </small>
              </label>
            </div>
          ) : null}

          {tab === "models" ? <ModelSettingsSection threadId={threadId} running={running} /> : null}
          {tab === "skills" ? <SkillsSettingsSection running={running} /> : null}
          {tab === "credentials" ? <WebsiteCredentialSettings /> : null}
          {tab === "mcp" ? (
            <MCPSettingsSection running={running} projectId={projectId} />
          ) : null}

          {tab === "prompt_rules" ? (
            <div className="settings-section">
              <h2>提示词规则</h2>
              <p>
                按全局、工程、会话的顺序叠加。提示词不能改变执行权限或跳过审批。
              </p>
              <div className="pref-tabs">
                {(["global","project","thread"] as const).map((scope,i)=>
                  <button key={scope} aria-pressed={ruleScope===scope} onClick={()=>setRuleScope(scope)}>{["全局","当前工程","当前会话"][i]}</button>)}
              </div>
              {renderRule(ruleScope,{global:"全局规则",project:"工程规则",thread:"会话规则"}[ruleScope],
                (ruleScope==="project"&&!projectId)||(ruleScope==="thread"&&!threadId))}
            </div>
          ) : null}

          {tab === "safety" ? (
            <div className="settings-section">
              <h2>权限与安全</h2>
              <label className="settings-field"><span>授权范围</span><select value={permissionScope} onChange={e=>{const scope=e.target.value;setPermissionScope(scope);if(scope==='task')void window.localAgent.getPermission().then(event=>{setAuthorization(event.payload?.authorization as typeof authorization);setPermissionTask(String(event.payload?.task_key||''));}).catch(error=>setError(String(error)));}}>
                <option value="global">全局默认（新工程继承）</option><option value="project" disabled={!projectId}>当前项目覆盖</option><option value="task" disabled={!threadId}>当前任务临时覆盖</option>
              </select></label>
              {permissionScope==='task'?<label className="settings-field"><span>当前任务</span><code>{permissionTask||"尚无可授权任务，请先创建任务"}</code></label>:null}
              {permissionScope!=='global'?<button onClick={()=>void changePermission('inherit')}>撤销本范围覆盖，继承上级权限</button>:null}
              <label className="settings-field">
                <span>权限模式</span>
                <select
                  value={permissionScope==='global'?(authorization?.global||permissionMode):permissionScope==='project'?(authorization?.projects[projectId||'']||'inherit'):(authorization?.tasks[permissionTask]||'inherit')}
                  disabled={busy||(permissionScope==='task'&&!permissionTask)}
                  onChange={(event) =>
                    void changePermission(
                      event.target.value as PermissionMode | "inherit"
                    )
                  }
                >
                  {permissionScope!=='global'?<option value="inherit">继承上级权限</option>:null}
                  <option value="read_only">只读</option>
                  <option value="workspace">工作区</option>
                  <option value="full_access">完全访问</option>
                </select>
              </label>
              <div className="settings-safety-note">
                <strong>安全边界</strong>
                <p>
                  完全访问允许普通工具连续执行，首次启用确认一次；不取得管理员权限，不绕过 UAC、锁屏或系统保护。高风险、凭据外传、未知副作用重放和远程发布仍单独限制。可随时撤销，新操作立即生效。
                </p>
              </div>
            </div>
          ) : null}
        </div>
      </div>

      {(tab==="agent"||tab==="context") && <footer className="settings-footer">
        <span>
          保存后应用到后续执行。
        </span>
        <button
          type="button"
          disabled={busy || running}
          onClick={() => void save()}
        >
          {busy ? "正在保存…" : "保存设置"}
        </button>
      </footer>}
    </section>
  );
}
