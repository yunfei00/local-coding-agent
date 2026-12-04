export type ModelInterruption = {
  source: "provider" | "gateway";
  category: "request_rate" | "token_rate" | "quota" | "unknown_rate" | "budget" | "time" | "loop";
  status: number;
  message: string;
};

export function classifyProviderLimit(status: number, payload: unknown): ModelInterruption | undefined {
  const body = (payload ?? {}) as Record<string, unknown>;
  const error = (typeof body.error === "object" && body.error ? body.error : body) as Record<string, unknown>;
  const hint = [error.code,error.type,error.message,typeof body.error === "string" && body.error]
    .filter(value=>typeof value==="string").join(" ").slice(0,8192);
  let category: ModelInterruption["category"];
  if (status === 402 || /insufficient[_ .-]?balance|billing[_ .-]?hard[_ .-]?limit|quota.{0,35}(?:exhausted|used up)|(?:free|plan|monthly|weekly|\d+[- ]hour).{0,45}(?:quota|allowance).{0,25}(?:exceeded|depleted)|欠费|余额不足|额度已用完|免费额度耗尽/i.test(hint)) {
    category = "quota";
  } else if (status !== 429) {
    return undefined;
  } else if (/Throttling\.AllocationQuota|\b(?:TPM|TPS)\b|token.{0,35}(?:rate limit|tokens per minute)|token(?:s)?[_ -](?:per[_ -](?:minute|second)|rate[_ -]limit)|令牌限流/i.test(hint)) {
    category = "token_rate";
  } else if (/\binsufficient_quota\b|quota_exceeded/i.test(hint)) {
    category = "quota";
  } else if (/Throttling\.(?:RateQuota|BurstRate|ResourceExhausted|ServiceOverloaded)|LimitRequests|limit_requests|rate_limit_exceeded|too many requests|requests?.{0,35}(?:throttl|rate limit)|\b(?:RPM|RPS)\b/i.test(hint)) {
    category = "request_rate";
  } else {
    category = "unknown_rate";
  }
  const message = {
    quota:"上游模型额度已耗尽，已停止请求",
    token_rate:"上游模型触发 Token 速率限制",
    request_rate:"上游模型触发请求频率限制",
    unknown_rate:"上游返回 429，未能确认是临时限流还是额度不足，已停止请求",
  }[category];
  return {source:"provider",category,status,message};
}

export function retryAfterMs(header: string | null, now: number): number | undefined {
  if (!header?.trim()) return undefined;
  if (/^\d+$/.test(header.trim())) return Number(header)*1000;
  if (!/^[A-Za-z]{3},.*GMT$/.test(header.trim())) return undefined;
  const at=Date.parse(header);
  return Number.isFinite(at) ? Math.max(0,at-now) : undefined;
}
