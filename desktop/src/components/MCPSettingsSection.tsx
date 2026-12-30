import { useEffect, useMemo, useState } from "react";

type McpTransport = "stdio" | "streamable_http";

type McpTool = {
  name: string;
  remote_tool: string;
  read_only: boolean;
  risk?: string;
};

type McpServer = {
  id: string;
  name: string;
  transport: McpTransport;
  command?: string | null;
  args?: string[];
  url?: string | null;
  cwd?: string | null;
  env?: Record<string, string>;
  secret_env_keys?: string[];
  enabled: boolean;
  trusted: boolean;
  timeout_seconds: number;
  scope?: "global" | "project";
  project_id?: string | null;
  secret_configured?: boolean;
  status?: {
    connected?: boolean;
    protocol_version?: string | null;
    server_name?: string | null;
    server_version?: string | null;
    effective_command?: string | null;
    error?: string | null;
  };
  tools?: McpTool[];
};

type NativeTool = {
  tool: string;
  action: string;
  description: string;
};

type ToolResult = {
  loading: boolean;
  error?: string;
  tools: NativeTool[];
};

type SecretStatus = {
  configured: boolean;
  keys: string[];
  stored: boolean;
  mode: "os_protected" | "session_only" | "environment" | "none";
};

type Draft = {
  id?: string;
  name: string;
  transport: McpTransport;
  command: string;
  argsText: string;
  url: string;
  cwd: string;
  envText: string;
  secretKeysText: string;
  enabled: boolean;
  trusted: boolean;
  timeout_seconds: number;
  scope: "global" | "project";
};

const emptyDraft = (): Draft => ({
  name: "",
  transport: "stdio",
  command: "",
  argsText: "",
  url: "",
  cwd: "",
  envText: "{}",
  secretKeysText: "",
  enabled: true,
  trusted: false,
  timeout_seconds: 30,
  scope: "global"
});

function readServers(event: AgentEnvelope): McpServer[] {
  const servers = event.payload?.servers;
  return Array.isArray(servers) ? (servers as McpServer[]) : [];
}

function toDraft(server: McpServer): Draft {
  return {
    id: server.id,
    name: server.name,
    transport: server.transport,
    command: server.command ?? "",
    argsText: (server.args ?? []).join("\n"),
    url: server.url ?? "",
    cwd: server.cwd ?? "",
    envText: JSON.stringify(server.env ?? {}, null, 2),
    secretKeysText: (server.secret_env_keys ?? []).join(", "),
    enabled: server.enabled,
    trusted: server.trusted,
    timeout_seconds: server.timeout_seconds ?? 30,
    scope: server.scope === "project" ? "project" : "global"
  };
}

/** 真实状态：只根据已保存的配置与本次连接测试结果推导，不把保存成功当成连接成功。 */
function statusLabel(
  server: McpServer | null,
  test: { status: string; message: string } | null
): { text: string; tone: "online" | "offline" | "warn" } {
  if (!server) return { text: "未选择服务", tone: "offline" };
  if (!server.enabled) return { text: "已禁用", tone: "offline" };
  if (!server.trusted) return { text: "未授权信任", tone: "warn" };
  if (test?.status === "connected") return { text: "已连接（本次测试）", tone: "online" };
  if (test?.status === "failed") return { text: "连接失败", tone: "warn" };
  if (server.status?.connected) return { text: "已连接", tone: "online" };
  if (server.status?.error) return { text: "连接失败：" + server.status.error.slice(0, 120), tone: "warn" };
  return { text: "等待任务启动", tone: "offline" };
}

function parseObject(
  value: string,
  label: string
): Record<string, string> {
  const parsed = JSON.parse(value || "{}") as unknown;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(label + " must be a JSON object.");
  }
  return Object.fromEntries(
    Object.entries(parsed as Record<string, unknown>).map(([key, item]) => [
      key,
      String(item)
    ])
  );
}

function splitValues(value: string): string[] {
  return Array.from(
    new Set(
      value
        .split(/[\n,]/)
        .map((item) => item.trim())
        .filter(Boolean)
    )
  );
}

export function MCPSettingsSection({
  running,
  projectId
}: {
  running: boolean;
  projectId?: string;
}) {
  const [servers, setServers] = useState<McpServer[]>([]);
  const [secrets, setSecrets] = useState<Record<string, SecretStatus>>({});
  const [draft, setDraft] = useState<Draft>(emptyDraft);
  const [secretInput, setSecretInput] = useState("");
  const [secretAction, setSecretAction] =
    useState<"keep" | "set" | "clear">("keep");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [toolResult, setToolResult] = useState<ToolResult>({ loading: false, tools: [] });
  const [testResult, setTestResult] = useState<{ status: string; message: string } | null>(null);

  const selected = useMemo(
    () => servers.find((item) => item.id === draft.id) ?? null,
    [servers, draft.id]
  );

  const applyResult = (
    result: {
      event: AgentEnvelope;
      secrets?: Record<string, SecretStatus>;
    },
    preferredId?: string
  ) => {
    const next = readServers(result.event);
    setServers(next);
    if (result.secrets) {
      setSecrets(result.secrets);
    }
    const id = preferredId ?? draft.id;
    const selectedNext = next.find((item) => item.id === id);
    if (selectedNext) {
      setDraft(toDraft(selectedNext));
    }
  };

  const load = async () => {
    setBusy(true);
    setError(null);
    try {
      const result = await window.localAgent.listMcpServers();
      applyResult(result);
    } catch (nextError) {
      setError(String(nextError));
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const choose = (server: McpServer) => {
    setDraft(toDraft(server));
    setSecretInput("");
    setSecretAction("keep");
    setMessage(null);
    setError(null);
    setToolResult({ loading: false, tools: [] });
    setTestResult(null);
  };

  const createNew = () => {
    setDraft(emptyDraft());
    setSecretInput("");
    setSecretAction("keep");
    setMessage(null);
    setError(null);
  };

  const save = async () => {
    if (running || busy) {
      return;
    }
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const env = parseObject(draft.envText, "环境变量");
      let secretValues: Record<string, string> | undefined;
      if (secretAction === "set") {
        secretValues = parseObject(
          secretInput || "{}",
          "受保护凭据"
        );
      }
      const secretKeys = Array.from(
        new Set([
          ...splitValues(draft.secretKeysText),
          ...Object.keys(secretValues ?? {})
        ])
      );
      if (draft.scope === "project" && !projectId) {
        throw new Error("请先打开一个工程，再保存工程级 MCP 服务。");
      }
      const server = {
        ...(draft.id ? { id: draft.id } : {}),
        name: draft.name.trim(),
        transport: draft.transport,
        command:
          draft.transport === "stdio"
            ? draft.command.trim()
            : "",
        args:
          draft.transport === "stdio"
            ? draft.argsText
                .split("\n")
                .map((item) => item.trim())
                .filter(Boolean)
            : [],
        url:
          draft.transport === "streamable_http"
            ? draft.url.trim()
            : "",
        cwd: draft.transport === "stdio" ? draft.cwd.trim() : "",
        env,
        secret_env_keys: secretKeys,
        enabled: draft.enabled,
        trusted: draft.trusted,
        timeout_seconds: draft.timeout_seconds,
        scope: draft.scope,
        project_id: draft.scope === "project" ? projectId ?? null : null
      };
      const result = await window.localAgent.upsertMcpServer(
        server,
        {
          action: secretAction,
          values: secretValues
        }
      );
      applyResult(result);
      const saved = readServers(result.event).find(
        (item) => item.name === server.name
      );
      if (saved) {
        setDraft(toDraft(saved));
      }
      setSecretInput("");
      setSecretAction("keep");
      setMessage("MCP 配置已保存。注意：保存成功不代表服务已连接，请使用“连接测试”。");
    } catch (nextError) {
      setError(String(nextError));
    } finally {
      setBusy(false);
    }
  };

  const discoverTools = async () => {
    if (!draft.id || running || busy) return;
    setToolResult({ loading: true, tools: [] });
    setError(null);
    try {
      const result = await window.localAgent.listMcpTools(draft.id, projectId);
      const entry = result.servers.find((item) => item.serverId === draft.id);
      if (entry?.error) {
        setToolResult({ loading: false, tools: [], error: entry.error });
        return;
      }
      setToolResult({
        loading: false,
        tools: (entry?.tools ?? []).map((tool) => ({
          tool: tool.tool,
          action: tool.action,
          description: tool.description
        }))
      });
    } catch (nextError) {
      setToolResult({ loading: false, tools: [], error: String(nextError) });
    }
  };

  const testConnection = async () => {
    if (!draft.id || running || busy) return;
    setTestResult({ status: "testing", message: "正在连接…" });
    try {
      const result = await window.localAgent.testMcpServer(draft.id, projectId);
      setTestResult({ status: result.status, message: result.message });
    } catch (nextError) {
      setTestResult({ status: "failed", message: String(nextError) });
    }
  };

  const remove = async () => {
    if (!draft.id || running || busy) {
      return;
    }
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const result = await window.localAgent.deleteMcpServer(draft.id);
      applyResult(result);
      createNew();
      setMessage("MCP 服务已删除。");
    } catch (nextError) {
      setError(String(nextError));
    } finally {
      setBusy(false);
    }
  };

  const refresh = async () => {
    if (running || busy) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const result = await window.localAgent.refreshMcpServers();
      applyResult(result);
      setMessage("MCP 状态已刷新（仅刷新配置，不代表已连接）。");
    } catch (nextError) {
      setError(String(nextError));
    } finally {
      setBusy(false);
    }
  };

  const selectedSecret = draft.id ? secrets[draft.id] : undefined;

  return (
    <div className="settings-section mcp-settings">
      <div className="mcp-settings-heading">
        <div>
          <h2>MCP 工具</h2>
          <p>
            管理本地进程和远程服务。工具调用需逐项审批，未登记的工具默认拒绝。
          </p>
        </div>
        <div className="settings-inline-actions">
          <button
            type="button"
            className="settings-secondary"
            disabled={busy || running}
            onClick={() => void refresh()}
          >
            {busy ? "处理中…" : "刷新"}
          </button>
          <button
            type="button"
            disabled={busy || running}
            onClick={createNew}
          >
            新建服务
          </button>
        </div>
      </div>

      {error ? <div className="error-banner">{error}</div> : null}
      {message ? <div className="settings-success">{message}</div> : null}

      <div className="mcp-layout">
        <aside className="mcp-server-list">
          {servers.length === 0 ? (
            <div className="mcp-empty">尚未配置 MCP 服务。</div>
          ) : (
            servers.map((server) => (
              <button
                type="button"
                key={server.id}
                className={
                  "mcp-server-item" +
                  (server.id === draft.id ? " active" : "")
                }
                onClick={() => choose(server)}
              >
                <span
                  className={
                    "mcp-status-dot " +
                    (server.enabled && server.trusted ? "online" : "offline")
                  }
                />
                <span className="mcp-server-copy">
                  <strong>{server.name}</strong>
                  <small>
                    {server.transport === "stdio" ? "本地进程" : "远程 HTTP"}
                    {" · "}
                    {server.scope === "project" ? "工程级" : "全局"}
                    {" · "}
                    {server.enabled ? "已启用" : "已禁用"}
                    {server.trusted ? "" : " · 未授权"}
                  </small>
                </span>
              </button>
            ))
          )}
        </aside>

        <div className="mcp-editor">
          <h3>{draft.id?"服务配置":"添加 MCP 服务"}</h3>
          <div className="settings-field-row">
            <label className="settings-field">
              <span>名称</span>
              <input
                value={draft.name}
                disabled={busy || running}
                placeholder="filesystem"
                onChange={(event) =>
                  setDraft((current) => ({
                    ...current,
                    name: event.target.value
                  }))
                }
              />
            </label>
            <label className="settings-field">
              <span>传输方式</span>
              <select
                value={draft.transport}
                disabled={busy || running}
                onChange={(event) =>
                  setDraft((current) => ({
                    ...current,
                    transport: event.target.value as McpTransport
                  }))
                }
              >
                <option value="stdio">stdio（本地进程）</option>
                <option value="streamable_http">
                  Streamable HTTP（远程）
                </option>
              </select>
            </label>
          </div>

          {draft.transport === "stdio" ? (
            <>
              <label className="settings-field">
                <span>可执行程序</span>
                <input
                  value={draft.command}
                  disabled={busy || running}
                  placeholder="node / npx / uvx / 可执行文件绝对路径"
                  onChange={(event) =>
                    setDraft((current) => ({
                      ...current,
                      command: event.target.value
                    }))
                  }
                />
                <small>
                  程序与参数分开传递，不经过 Shell 拼接。建议填写绝对路径，
                  避免 PATH 变化导致启动失败。
                </small>
              </label>
              <label className="settings-field">
                <span>参数（每行一个）</span>
                <textarea
                  className="mcp-textarea"
                  value={draft.argsText}
                  disabled={busy || running}
                  placeholder={"-y\n@modelcontextprotocol/server-filesystem\nC:\\code"}
                  onChange={(event) =>
                    setDraft((current) => ({
                      ...current,
                      argsText: event.target.value
                    }))
                  }
                />
              </label>
              <label className="settings-field">
                <span>工作目录（可选，绝对路径）</span>
                <input
                  value={draft.cwd}
                  disabled={busy || running}
                  placeholder={"D:\\code\\my-project"}
                  onChange={(event) =>
                    setDraft((current) => ({
                      ...current,
                      cwd: event.target.value
                    }))
                  }
                />
              </label>
            </>
          ) : (
            <label className="settings-field">
              <span>服务地址</span>
              <input
                value={draft.url}
                disabled={busy || running}
                placeholder="https://example.com/mcp"
                onChange={(event) =>
                  setDraft((current) => ({
                    ...current,
                    url: event.target.value
                  }))
                }
              />
              <small>
                仅允许 HTTPS；本地回环地址（127.0.0.1 / localhost）可使用 HTTP。
                地址中不得包含账号、密码或 Token。
              </small>
            </label>
          )}

          <div className="settings-field-row">
            <label className="settings-field">
              <span>超时（秒）</span>
              <input
                type="number"
                min={1}
                max={300}
                value={draft.timeout_seconds}
                disabled={busy || running}
                onChange={(event) =>
                  setDraft((current) => ({
                    ...current,
                    timeout_seconds:
                      Number(event.target.value) || 30
                  }))
                }
              />
              <small>同时用于启动、工具发现与工具执行。</small>
            </label>
            <label className="settings-field">
              <span>作用范围</span>
              <select
                value={draft.scope}
                disabled={busy || running}
                onChange={(event) =>
                  setDraft((current) => ({
                    ...current,
                    scope: event.target.value as "global" | "project"
                  }))
                }
              >
                <option value="global">全局（所有工程可用）</option>
                <option value="project" disabled={!projectId}>
                  当前工程专用
                </option>
              </select>
              <small>
                {draft.scope === "project"
                  ? "仅在当前工程任务中启动，其他工程不可见。"
                  : "全局服务在任意工程任务中启动。"}
              </small>
            </label>
          </div>

          <h3>授权与访问</h3>
          <div className="mcp-switches">
            <label className="settings-toggle">
              <input
                type="checkbox"
                checked={draft.enabled}
                disabled={busy || running}
                onChange={(event) =>
                  setDraft((current) => ({
                    ...current,
                    enabled: event.target.checked
                  }))
                }
              />
              启用
            </label>
            <label className="settings-toggle">
              <input
                type="checkbox"
                checked={draft.trusted}
                disabled={busy || running}
                onChange={(event) =>
                  setDraft((current) => ({
                    ...current,
                    trusted: event.target.checked
                  }))
                }
              />
              授权启动该服务
            </label>
          </div>
          <details className="mcp-advanced" key={draft.id??"new"}>
            <summary>环境变量、请求头与凭据</summary>

          <label className="settings-field">
            <span>
              {draft.transport === "stdio"
                ? "非敏感环境变量 · JSON"
                : "非敏感请求头 · JSON"}
            </span>
            <textarea
              className="mcp-textarea"
              value={draft.envText}
              disabled={busy || running}
              onChange={(event) =>
                setDraft((current) => ({
                  ...current,
                  envText: event.target.value
                }))
              }
            />
            <small>
              {draft.transport === "stdio"
                ? "可写 ${HOME} 这类环境变量引用。"
                : "这些请求头会随 HTTP 客户端发送。"}
              {" "}敏感内容请使用下方受保护凭据，不要写在这里。
            </small>
          </label>

          <label className="settings-field">
            <span>
              {draft.transport === "stdio"
                ? "凭据环境变量名"
                : "凭据请求头名"}
            </span>
            <input
              value={draft.secretKeysText}
              disabled={busy || running}
              placeholder="GITHUB_TOKEN, API_KEY"
              onChange={(event) =>
                setDraft((current) => ({
                  ...current,
                  secretKeysText: event.target.value
                }))
              }
            />
            <small>
              数据库只保存键名，值来自 Windows 受保护存储或进程环境变量。
            </small>
          </label>

          <label className="settings-field">
            <span>
              {draft.transport === "stdio"
                ? "凭据值 · JSON"
                : "凭据请求头值 · JSON"}
            </span>
            <input
              type="password"
              value={secretInput}
              disabled={busy || running}
              placeholder={
                selectedSecret?.configured
                  ? "已配置 — 留空表示保留现有值"
                  : '{"GITHUB_TOKEN":"..."}'
              }
              onChange={(event) => {
                setSecretInput(event.target.value);
                setSecretAction(
                  event.target.value ? "set" : "keep"
                );
              }}
            />
            <small>
              {selectedSecret?.configured
                ? "已通过 " +
                  selectedSecret.mode.replace("_", " ") +
                  " 配置"
                : selected?.secret_configured
                  ? "已通过进程环境变量配置。"
                  : "尚未配置受保护凭据。"}
            </small>
          </label>

          {selectedSecret?.configured ? (
            <div className="settings-inline-actions">
              <button
                type="button"
                className="settings-secondary"
                disabled={busy || running}
                onClick={() => {
                  setSecretInput("");
                  setSecretAction("clear");
                  setMessage(
                    "保存该服务时将清除受保护凭据。"
                  );
                }}
              >
                清除受保护凭据
              </button>
            </div>
          ) : null}

          </details>
          <div className="mcp-trust-note">
            <strong>
              {draft.trusted ? "已授权启动该服务" : "默认不启动、不授权"}
            </strong>
            <p>
              信任只表示允许启动该服务并读取其工具清单，不等于放开工具调用。
              每个工具仍需在任务中单独审批；只读模式一律拒绝 MCP 工具。
              可信 MCP 子进程仍拥有当前 Windows 用户权限，应用层审批不是操作系统沙箱。
            </p>
          </div>

          <div className="mcp-runtime-detail">
            <strong>当前状态</strong>
            <span>{statusLabel(selected, testResult).text}</span>
            {testResult?.message ? <small>{testResult.message}</small> : null}
          </div>

          {selected?.status?.effective_command ? (
            <div className="mcp-runtime-detail">
              <strong>实际启动命令</strong>
              <code>{selected.status.effective_command}</code>
            </div>
          ) : null}

          {selected?.status?.error ? (
            <div className="settings-warning">
              {selected.status.error}
            </div>
          ) : null}

          <div className="settings-inline-actions">
            <button
              type="button"
              className="settings-secondary"
              disabled={!draft.id || busy || running}
              onClick={() => void testConnection()}
            >
              连接测试
            </button>
            <button
              type="button"
              className="settings-secondary"
              disabled={!draft.id || busy || running}
              onClick={() => void discoverTools()}
            >
              {toolResult.loading ? "读取中…" : "查看工具清单"}
            </button>
          </div>

          {toolResult.error ? (
            <div className="settings-warning">工具清单读取失败：{toolResult.error}</div>
          ) : null}

          {toolResult.tools.length > 0 ? (
            <div className="mcp-tool-preview">
              <strong>已发现的工具（{toolResult.tools.length}）</strong>
              {toolResult.tools.map((tool) => (
                <div key={tool.action}>
                  <code>{tool.action}</code>
                  <span>{tool.description || "无描述"}</span>
                </div>
              ))}
            </div>
          ) : null}

          {selected && (selected.tools ?? []).length > 0 ? (
            <div className="mcp-tool-preview">
              <strong>已登记工具</strong>
              {(selected.tools ?? []).map((tool) => (
                <div key={tool.name}>
                  <code>{tool.remote_tool}</code>
                  <span>
                    {tool.read_only ? "只读声明" : tool.risk ?? "需要审批"}
                  </span>
                </div>
              ))}
            </div>
          ) : null}

          <div className="settings-bottom-actions">
            <button
              type="button"
              disabled={busy || running || !draft.name.trim()}
              onClick={() => void save()}
            >
              {draft.id ? "保存配置" : "添加服务"}
            </button>
            {draft.id ? (
              <button
                type="button"
                className="settings-secondary"
                disabled={busy || running}
                onClick={() => {if(window.confirm("确认删除此 MCP 服务？"))void remove();}}
              >
                删除服务
              </button>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
}
