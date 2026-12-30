import { useEffect, useMemo, useState } from "react";

import { formatDiagnosticsReport } from "../lib/diagnostics";
import { ExecutionSummary, TurnTrace } from "./ExecutionSummary";

type Props = {
  onClose: () => void;
  threadId?:string;
};

type DiagnosticPayload = Record<string, unknown>;

type DiagnosticBundle = {
  agent: DiagnosticPayload;
  desktop: Record<string, unknown>;
};

function objectValue(
  value: unknown
): Record<string, unknown> {
  return value && typeof value === "object"
    ? (value as Record<string, unknown>)
    : {};
}

function stringValue(value: unknown, fallback = "—"): string {
  if (value === null || value === undefined || value === "") {
    return fallback;
  }
  return String(value);
}

function booleanLabel(value: unknown): string {
  return value ? "是" : "否";
}

export function DiagnosticsPanel({ onClose,threadId }: Props) {
  const [bundle, setBundle] = useState<DiagnosticBundle | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tracePath,setTracePath]=useState('');

  const load = async () => {
    setBusy(true);
    setError(null);
    try {
      const result = await window.localAgent.getDiagnostics();
      setBundle({
        agent: result.event.payload ?? {},
        desktop: result.desktop
      });
    } catch (nextError) {
      setError(String(nextError));
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const report = useMemo(
    () =>
      bundle
        ? formatDiagnosticsReport({
            desktop: bundle.desktop,
            agent: bundle.agent
          })
        : "",
    [bundle]
  );

  const application = objectValue(bundle?.agent.application);
  const runtime = objectValue(bundle?.agent.runtime);
  const provider = objectValue(bundle?.agent.provider);
  const context = objectValue(bundle?.agent.context);
  const permission = objectValue(bundle?.agent.permission);
  const workspace = objectValue(bundle?.agent.workspace);
  const detection = objectValue(workspace.detection);
  const database = objectValue(bundle?.agent.database);
  const counts = objectValue(database.counts);
  const promptRules = objectValue(bundle?.agent.prompt_rules);
  const mcp = objectValue(bundle?.agent.mcp);
  const mcpServers = Array.isArray(mcp.servers)
    ? (mcp.servers as unknown[])
    : [];
  const redaction = objectValue(bundle?.agent.redaction);
  const recentErrors = Array.isArray(bundle?.agent.recent_errors)
    ? (bundle?.agent.recent_errors as unknown[])
    : [];

  const copy = async () => {
    if (!report) {
      return;
    }
    setError(null);
    try {
      await window.localAgent.copyDiagnostics(report);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch (nextError) {
      setError(String(nextError));
    }
  };

  return (
    <section className="diagnostics-panel">
      <header className="diagnostics-header">
        <div>
          <div className="eyebrow">LOCAL CODING AGENT</div>
          <h1>运行诊断</h1>
        </div>
        <div className="diagnostics-actions">
          <button
            type="button"
            disabled={busy}
            onClick={() => void load()}
          >
            {busy ? "刷新中…" : "刷新"}
          </button>
          <button
            type="button"
            disabled={!report}
            onClick={() => void copy()}
          >
            {copied ? "已复制" : "复制报告"}
          </button>
          <button type="button" onClick={onClose}>
            关闭
          </button>
        </div>
      </header>

      <div className="diagnostics-content">
        {error ? <div className="error-banner">{error}</div> : null}

        {!bundle ? (
          <div className="diagnostics-loading">
            {busy ? "正在收集诊断信息…" : "无法获取诊断信息。"}
          </div>
        ) : (
          <>
            <div className="diagnostics-grid">
              <section className="diagnostics-card">
                <h2>智能体与工作区状态</h2>
                <dl>
                  <div><dt>智能体</dt><dd>{objectValue(bundle.agent.agent_state).running ? "运行中" : "空闲"}</dd></div>
                  <div><dt>工作树</dt><dd>{stringValue(objectValue(bundle.agent.worktree).status)} · {stringValue(objectValue(bundle.agent.worktree).count, "0")}</dd></div>
                  <div><dt>工程索引</dt><dd>{stringValue(objectValue(bundle.agent.repository_map).file_count, "0")} 个文件 · 版本 {stringValue(objectValue(bundle.agent.repository_map).revision, "0")}</dd></div>
                </dl>
              </section>
              {bundle.agent.last_turn_trace ? <ExecutionSummary trace={bundle.agent.last_turn_trace as TurnTrace} /> : null}
              <section className="diagnostics-card">
                <h2>应用</h2>
                <dl>
                  <div>
                    <dt>版本</dt>
                    <dd>{stringValue(application.version)}</dd>
                  </div>
                  <div>
                    <dt>协议</dt>
                    <dd>{stringValue(application.protocol)}</dd>
                  </div>
                  <div>
                    <dt>桌面端</dt>
                    <dd>{stringValue(bundle.desktop.app_version)}</dd>
                  </div>
                  <div>
                    <dt>打包版本</dt>
                    <dd>{booleanLabel(bundle.desktop.packaged)}</dd>
                  </div>
                </dl>
              </section>

              <section className="diagnostics-card">
                <h2>平台</h2>
                <dl>
                  <div>
                    <dt>系统</dt>
                    <dd>
                      {stringValue(runtime.platform)}{" "}
                      {stringValue(runtime.platform_release, "")}
                    </dd>
                  </div>
                  <div>
                    <dt>架构</dt>
                    <dd>{stringValue(runtime.architecture)}</dd>
                  </div>
                  <div>
                    <dt>Python</dt>
                    <dd>{stringValue(runtime.python)}</dd>
                  </div>
                  <div>
                    <dt>Electron</dt>
                    <dd>{stringValue(bundle.desktop.electron)}</dd>
                  </div>
                </dl>
              </section>

              <section className="diagnostics-card">
                <h2>模型服务</h2>
                <dl>
                  <div>
                    <dt>名称</dt>
                    <dd>{stringValue(provider.provider)}</dd>
                  </div>
                  <div>
                    <dt>在线</dt>
                    <dd>{booleanLabel(provider.online)}</dd>
                  </div>
                  <div>
                    <dt>模型</dt>
                    <dd>
                      {stringValue(
                        provider.default_model ?? provider.preferred_model
                      )}
                    </dd>
                  </div>
                  <div>
                    <dt>模型数</dt>
                    <dd>{stringValue(provider.model_count, "0")}</dd>
                  </div>
                </dl>
                {provider.error ? (
                  <div className="diagnostics-inline-error">
                    {stringValue(
                      objectValue(provider.error).message,
                      "模型服务异常"
                    )}
                  </div>
                ) : null}
              </section>

              <section className="diagnostics-card">
                <h2>上下文</h2>
                <dl>
                  <div>
                    <dt>容量</dt>
                    <dd>{stringValue(context.window_tokens)}</dd>
                  </div>
                  <div>
                    <dt>预留输出</dt>
                    <dd>{stringValue(context.reserved_output_tokens)}</dd>
                  </div>
                  <div>
                    <dt>权限</dt>
                    <dd>{stringValue(permission.mode)}</dd>
                  </div>
                  <div>
                    <dt>最近用量</dt>
                    <dd>
                      {context.last_usage
                        ? stringValue(
                            objectValue(context.last_usage)
                              .estimated_input_tokens
                          )
                        : "暂无完整用量记录"}
                    </dd>
                  </div>
                </dl>
              </section>

              <section className="diagnostics-card diagnostics-wide">
                <h2>工作区</h2>
                {bundle.agent.workspace ? (
                  <dl>
                    <div>
                      <dt>名称</dt>
                      <dd>{stringValue(workspace.name)}</dd>
                    </div>
                    <div>
                      <dt>路径</dt>
                      <dd className="diagnostics-mono">
                        {stringValue(workspace.path)}
                      </dd>
                    </div>
                    <div>
                      <dt>检测结果</dt>
                      <dd>
                        {Array.isArray(detection.detected)
                          ? detection.detected.join(", ") || "无"
                          : "无"}
                      </dd>
                    </div>
                    <div>
                      <dt>会话</dt>
                      <dd>{stringValue(workspace.thread_count, "0")}</dd>
                    </div>
                  </dl>
                ) : (
                  <p>未打开工作区。</p>
                )}
              </section>

              <section className="diagnostics-card">
                <h2>MCP</h2>
                <dl>
                  <div>
                    <dt>服务</dt>
                    <dd>{stringValue(mcp.server_count, "0")}</dd>
                  </div>
                  <div>
                    <dt>已启用</dt>
                    <dd>{stringValue(mcp.enabled_count, "0")}</dd>
                  </div>
                  <div>
                    <dt>已连接</dt>
                    <dd>{stringValue(mcp.connected_count, "0")}</dd>
                  </div>
                  <div>
                    <dt>工具</dt>
                    <dd>{stringValue(mcp.tool_count, "0")}</dd>
                  </div>
                </dl>
                {mcpServers.length > 0 ? (
                  <div className="diagnostics-mcp-list">
                    {mcpServers.map((raw, index) => {
                      const item = objectValue(raw);
                      return (
                        <div key={stringValue(item.name, String(index))}>
                          <span
                            className={
                              "mcp-status-dot " +
                              (item.connected ? "online" : "offline")
                            }
                          />
                          <strong>{stringValue(item.name)}</strong>
                          <span>
                            {item.connected ? "connected" : "offline"}
                            {" · "}
                            {stringValue(item.tool_count, "0")} 个工具
                          </span>
                        </div>
                      );
                    })}
                  </div>
                ) : null}
              </section>

              <section className="diagnostics-card">
                <h2>数据库</h2>
                <dl>
                  <div>
                    <dt>数据结构</dt>
                    <dd>{stringValue(database.schema_version)}</dd>
                  </div>
                  <div>
                    <dt>快速检查</dt>
                    <dd>{stringValue(database.quick_check)}</dd>
                  </div>
                  <div>
                    <dt>消息</dt>
                    <dd>{stringValue(counts.messages, "0")}</dd>
                  </div>
                  <div>
                    <dt>工具调用</dt>
                    <dd>{stringValue(counts.tool_calls, "0")}</dd>
                  </div>
                </dl>
              </section>

              <section className="diagnostics-card">
                <h2>提示词规则</h2>
                <dl>
                  {["global", "project", "thread"].map((scope) => {
                    const item = objectValue(promptRules[scope]);
                    return (
                      <div key={scope}>
                        <dt>{scope}</dt>
                        <dd>
                          {item.configured
                            ? item.enabled
                              ? "Configured · enabled"
                              : "Configured · disabled"
                            : "未配置"}
                        </dd>
                      </div>
                    );
                  })}
                </dl>
              </section>
            </div>

            <details className="diagnostics-card">
              <summary>本会话请求追踪</summary>
              {(Array.isArray(bundle?.agent.runtime_events)?bundle.agent.runtime_events:[]).slice(-12).map((raw,index)=>{
                const event=objectValue(raw),meta=objectValue(event.metadata);
                return <p key={String(event.event_id || index)}>{String(event.label || event.kind)} · {String(event.request_id || '')} · HTTP {String(meta.http_status ?? '未收到响应')} · {meta.request_sent===true?'已发送':meta.request_sent===false?'未发送':'发送状态待确认'}<br/>{String(meta.reason || meta.error_code || '')}</p>;
              })}
              <button type="button" disabled={!threadId} onClick={()=>void window.localAgent.taskRequest(threadId!,'task.runtime.events',{export:true}).then(event=>setTracePath(String(event.payload?.json_path || ''))).catch(e=>setError(String(e)))}>导出完整请求事件 JSON</button>
              {tracePath?<p>完整事件文件：{tracePath}</p>:null}
            </details>
            <section className="diagnostics-errors">
              <div className="diagnostics-section-title">
                <div>
                  <h2>近期错误（已脱敏）</h2>
                  <p>
                    这里只保留错误元数据，不含聊天和提示词正文。
                  </p>
                </div>
                <span>{recentErrors.length}</span>
              </div>

              {recentErrors.length === 0 ? (
                <div className="diagnostics-empty">近期无错误。</div>
              ) : (
                <div className="diagnostics-error-list">
                  {recentErrors.map((raw, index) => {
                    const item = objectValue(raw);
                    return (
                      <div
                        className="diagnostics-error-row"
                        key={
                          stringValue(item.timestamp, String(index)) +
                          ":" +
                          index
                        }
                      >
                        <div>
                          <strong>{stringValue(item.code)}</strong>
                          <span>{stringValue(item.source)}</span>
                        </div>
                        <p>{stringValue(item.message)}</p>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>

            <section className="diagnostics-redaction">
              <strong>已脱敏</strong>
              <span>
                接口密钥 {booleanLabel(redaction.api_keys)} · MCP 凭据{" "}
                {booleanLabel(redaction.mcp_credentials)} · 提示词正文 {booleanLabel(redaction.prompt_rule_content)} · 聊天历史 {booleanLabel(redaction.chat_history)} · 用户目录{" "}
                {booleanLabel(redaction.home_path)}
              </span>
            </section>

            <details className="diagnostics-report-preview">
              <summary>预览要复制的报告</summary>
              <pre>{report}</pre>
            </details>
          </>
        )}
      </div>
    </section>
  );
}
