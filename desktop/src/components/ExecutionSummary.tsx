import { useState } from "react";
import { formatTurnTrace } from "../lib/diagnostics";

export type TurnTrace = { provider?: string; model?: string; execution_summary?: {
  model_steps?: number; tool_calls?: number; tool_duration_ms?: number;
  tool_failures?: number; provider_retries?: number; tool_retries?:number; provider_requests?:number; elapsed_ms?: number;
  context_token_estimate?: number; context_sources?: Record<string, number>;
  last_model_activity_at?:number; reported_token_usage?:{requests:number;input:number;output:number;total:number};
  compactions?:number; compaction_phase?:string;
} };

export function ExecutionSummary({ trace }: { trace: TurnTrace }) {
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState("");
  const metrics = trace.execution_summary;
  if (!metrics) return null;
  return <details className="execution-summary">
    <summary>{trace.model} · {metrics.model_steps ?? 0} steps · {metrics.tool_calls ?? 0} tools · {((metrics.elapsed_ms ?? 0) / 1000).toFixed(1)}s</summary>
    <div className="execution-summary-body">
      <span>{trace.provider} · 工具耗时 {metrics.tool_duration_ms ?? 0} ms · 工具失败 {metrics.tool_failures ?? 0} · 工具重试 {metrics.tool_retries ?? 0} · 模型请求 {metrics.provider_requests ?? 0} · 模型请求重试 {metrics.provider_retries ?? 0}</span>
      <span>{metrics.context_token_estimate===undefined?"上下文用量未报告":`OpenCode 上下文用量约 ${metrics.context_token_estimate} Token`}</span>
      {metrics.compactions!==undefined&&<span>本轮上下文压缩 {metrics.compactions} 次
        {metrics.compaction_phase==="started"?" · 压缩中":metrics.compaction_phase==="failed"?" · 上次压缩失败":""}</span>}
      {metrics.last_model_activity_at&&<span>最近模型输出 {new Date(metrics.last_model_activity_at).toLocaleTimeString()}</span>}
      {metrics.reported_token_usage&&metrics.reported_token_usage.requests>0&&<span>
        供应商实报 {metrics.reported_token_usage.requests} / {metrics.provider_requests??0} 次请求
        · 输入 {metrics.reported_token_usage.input} · 输出 {metrics.reported_token_usage.output} · 合计 {metrics.reported_token_usage.total} Token
      </span>}
      <div>{Object.entries(metrics.context_sources ?? {}).map(([source, count]) => <span className="context-source" key={source}>{source.replaceAll("_", " ")}: {count}</span>)}</div>
      <button type="button" onClick={() => {
        void window.localAgent.copyDiagnostics(formatTurnTrace(trace)).then(() => setCopied(true)).catch(cause => setError(String(cause)));
      }}>{copied ? "Copied" : "Copy sanitized trace"}</button>
      {error && <span role="alert">{error}</span>}
    </div>
  </details>;
}
