export type DiagnosticValue =
  | null
  | boolean
  | number
  | string
  | DiagnosticValue[]
  | { [key: string]: DiagnosticValue };

const SENSITIVE_KEY = /(api[_-]?key|(?:^|[_-])(?:access_token|refresh_token|auth_token|token_value|token)(?:$|[_-])|secret|password|authorization|cookie|credential|private[_-]?key|environment|^env$|prompt|messages?|reasoning|chain.of.thought)/i;
const SECRET_PATTERNS = [
  /((?:cookie|set-cookie)["']?\s*[:=]\s*)[^\r\n]+/gi,
  /(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi,
  /\bsk-[A-Za-z0-9_-]{8,}\b/g,
  /((?:api[_-]?key|access[_-]?token|secret|password)\s*[:=]\s*)[^\s,;]+/gi
];

function sanitizeString(value: string): string {
  let next = value;
  for (const pattern of SECRET_PATTERNS) {
    next = next.replace(pattern, (_match, prefix?: unknown) =>
      (typeof prefix === "string" ? prefix : "") + "<REDACTED>"
    );
  }
  next = next.replace(/(https?:\/\/)[^\s/@]+:[^\s/@]+@/gi, "$1<REDACTED>@")
    .replace(/([?&](?:token|key|password|secret|credential)=)[^&\s]+/gi, "$1<REDACTED>")
    .replace(/(Authorization\s*[:=]\s*)(?:Basic\s+)?[^\s,;]+/gi, "$1<REDACTED>");
  return next;
}

export function sanitizeDiagnostics(value: unknown): DiagnosticValue {
  if (value === null || value === undefined) {
    return null;
  }
  if (
    typeof value === "boolean" ||
    typeof value === "number"
  ) {
    return value;
  }
  if (typeof value === "string") {
    return sanitizeString(value);
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeDiagnostics(item));
  }
  if (typeof value === "object") {
    const result: Record<string, DiagnosticValue> = {};
    for (const [key, item] of Object.entries(
      value as Record<string, unknown>
    )) {
      if (SENSITIVE_KEY.test(key)) {
        if (
          key.endsWith("_tokens") || key === "context_token_estimate" ||
          key === "prompt_rules" ||
          key === "redaction" ||
          (key === "messages" && typeof item === "number")
        ) {
          result[key] = sanitizeDiagnostics(item);
        } else {
          result[key] = "<REDACTED>";
        }
        continue;
      }
      result[key] = sanitizeDiagnostics(item);
    }
    return result;
  }
  return sanitizeString(String(value));
}

export function formatDiagnosticsReport(value: unknown): string {
  const safe = sanitizeDiagnostics(value);
  return [
    "Local Coding Agent Diagnostics",
    "Generated report is redacted for support sharing.",
    "",
    JSON.stringify(safe, null, 2)
  ].join("\n");
}

/** Export only allowlisted numeric metrics; never include prompts or tool payloads. */
export function formatTurnTrace(
  turn: Record<string, unknown>
): string {
  const allowed = ["provider", "model", "finish_reason", "model_steps",
    "tool_calls", "prompt_eval_count", "eval_count"];
  const safe: Record<string, unknown> = {};
  for (const key of allowed) {
    const value = turn[key];
    if (typeof value === "number" && Number.isFinite(value)) {
      safe[key] = value;
    } else if (typeof value === "string" && key !== "model") {
      safe[key] = value.slice(0, 100);
    } else if (key === "model" && typeof value === "string") {
      safe[key] = value.slice(0, 100);
    }
  }
  const summary = turn.execution_summary;
  if (summary && typeof summary === "object" && !Array.isArray(summary)) {
    const metrics: Record<string, number> = {};
    for (const key of ["elapsed_ms", "tool_duration_ms", "tool_failures",
      "provider_retries", "provider_requests", "tool_retries", "model_steps", "tool_calls", "context_token_estimate"]) {
      const value = (summary as Record<string, unknown>)[key];
      if (typeof value === "number" && Number.isFinite(value)) {
        metrics[key] = value;
      }
    }
    safe.execution_summary = metrics;
    const sources = (summary as Record<string, unknown>).context_sources;
    if (sources && typeof sources === "object") {
      const selected: Record<string, number> = {};
      for (const key of ["pinned_file", "mentioned_file", "repo_map", "history", "tool_output", "system_rules", "task_plan"]) {
        const count = (sources as Record<string, unknown>)[key];
        if (typeof count === "number" && Number.isFinite(count)) selected[key] = count;
      }
      safe.context_sources = selected;
    }
  }
  return JSON.stringify(sanitizeDiagnostics(safe), null, 2);
}
