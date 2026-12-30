import type {NativeMcpConfig} from "./openCodeMcpConfig";
import {MAX_IMAGE_BYTES,MAX_SIDE} from "./visionInput";
import {resolveLocalModelLimits} from "./sharedLocalProfiles";
type Connection = { connection_id: string; display_name: string; provider_type: "ollama" | "openai_compatible"; base_url: string; credential_reference: string | null; enabled: boolean };
type ModelProfile = { model_profile_id: string; connection_id: string; model_id: string; display_name: string; context_window?: number | null; max_output_tokens?: number | null; temperature?: number | null; tool_mode?: string; supports_vision?: boolean; ollama_thinking?:"auto"|"on"|"off" };
export function modelRequestByteLimit(context:number,vision=false):number {
  const textBytes=Math.max(2_000_000,context*12+1024*1024);
  return Math.min(32*1024*1024,textBytes+(vision?18*1024*1024:0));
}
export function resolveOpenCodeModelLimits(profile:ModelProfile,local=false):{context:number;output:number}{
  const context=profile.context_window??32768;
  const output=local?resolveLocalModelLimits(profile.context_window,profile.max_output_tokens).maxOutput:(profile.max_output_tokens??Math.min(2048,Math.floor(context/4)));
  if(!Number.isSafeInteger(context)||context<1024||context>1048576)throw new Error("Invalid OpenCode context window: "+profile.display_name);
  if(!Number.isSafeInteger(output)||output<64||output>131072||output>=context)throw new Error("Invalid OpenCode output limit: "+profile.display_name);
  return {context,output};
}
export type ModelCatalog = { connections: Connection[]; profiles: ModelProfile[] };
type TaskConfig = { roles?: Record<string, { model_profile_id?: string | null }>; budget?: Record<string, number | null> };

export type OpenCodeProviderConfig = {
  package: string;
  settings: { baseURL: string; apiKey?: string };
  models: Record<string, { name: string; capabilities?: { tools?: boolean; input?: string[] }; limit?: { context?: number; output?: number } }>;
};

export type OpenCodeConfig = {
  providers?: Record<string, OpenCodeProviderConfig>;
  provider?: Record<string, never>;
  enabled_providers?: string[];
  policies?: Array<{ action: string; resource: string; effect: string }>;
  model?: string;
  skills?: string[];
  mcp?: NativeMcpConfig;
  media?:{image:{auto_resize:boolean;max_width:number;max_height:number;max_base64_bytes:number}};
};

export function buildOpenCodeConfig(options: {
  catalog: ModelCatalog;
  config: TaskConfig;
  credentials: Record<string, string>;
  selectedProfileId?: string | null;
  skillDirectories?: readonly string[];
  mcp?: NativeMcpConfig;
}): OpenCodeConfig {
  const { catalog, config, credentials, selectedProfileId } = options;
  const enabledConnections = new Map(
    catalog.connections.filter((c) => c.enabled).map((c) => [c.connection_id, c]),
  );
  const providers: Record<string, OpenCodeProviderConfig> = {};
  const selectedProfile = selectedProfileId ? catalog.profiles.find(profile =>
    profile.model_profile_id === selectedProfileId && enabledConnections.has(profile.connection_id)) : undefined;
  if (selectedProfileId && !selectedProfile) throw new Error("Selected OpenCode profile is unavailable");

  for (const profile of catalog.profiles) {
    if (selectedProfile && profile !== selectedProfile) continue;
    const connection = enabledConnections.get(profile.connection_id);
    if (!connection) continue;
    const providerId = sanitizeId(connection.connection_id);
    const provider = providers[providerId] ?? {
      package: connection.provider_type === "openai_compatible" && /^(kimi-k3|kimi-k3\.1-pro)$/i.test(profile.model_id)
        ? "@opencode/ai/providers/moonshot/chat" : "@opencode/ai/providers/openai-compatible",
      settings: { baseURL: normalizeBaseUrl(connection) },
      models: {},
    };
    const credential = resolveCredential(connection, credentials);
    if (credential) provider.settings.apiKey = credential;
    else if (connection.provider_type === "ollama") provider.settings.apiKey = "ollama";
    provider.models[sanitizeModelKey(profile.model_id)] = {
      name: profile.display_name || profile.model_id,
      capabilities: { tools: profile.tool_mode !== "none" },
      limit: resolveOpenCodeModelLimits(profile,connection.provider_type === "ollama"),
    };
    providers[providerId] = provider;
  }

  const profileIds = new Set(catalog.profiles.map((p) => p.model_profile_id));
  const selected = selectedProfileId && profileIds.has(selectedProfileId) ? selectedProfileId : null;
  const executor = config.roles?.executor?.model_profile_id;
  const defaultProfileId = selected || (executor && profileIds.has(executor) ? executor : null);
  const model = defaultProfileId ? resolveModelRef(defaultProfileId, catalog, enabledConnections) : undefined;

  const providerIds = Object.keys(providers);
  const policies = [
    { action: "provider.use", resource: "*", effect: "deny" as const },
    ...providerIds.map((id) => ({ action: "provider.use", resource: id, effect: "allow" as const })),
  ];

  return {
    providers,
    policies,
    ...(options.mcp ? {mcp:options.mcp} : {}),
    ...(options.skillDirectories?.length ? {skills:[...options.skillDirectories]} : {}),
    ...(model ? { model } : {}),
  };
}

function sanitizeId(value: string): string {
  return value.replace(/[^A-Za-z0-9_-]/g, "-").replace(/^-+|-+$/g, "").slice(0, 100) || "provider";
}

function sanitizeModelKey(modelId: string): string {
  return modelId.trim();
}

function normalizeBaseUrl(connection: Connection): string {
  const url = new URL(connection.base_url);
  const base = connection.base_url.replace(/\/+$/, "");
  return url.pathname === "/" ? `${base}/v1` : base;
}

function resolveCredential(connection: Connection, credentials: Record<string, string>): string | undefined {
  const ref = connection.credential_reference;
  if (ref && typeof credentials[ref] === "string" && credentials[ref]) return credentials[ref];
  const byConnection = credentials[`connection-${connection.connection_id}`];
  if (typeof byConnection === "string" && byConnection) return byConnection;
  if (ref === "legacy-openai" && typeof credentials["legacy-openai"] === "string" && credentials["legacy-openai"]) {
    return credentials["legacy-openai"];
  }
  return undefined;
}

function resolveModelRef(
  profileId: string,
  catalog: ModelCatalog,
  enabledConnections: Map<string, Connection>,
): string | undefined {
  const profile = catalog.profiles.find((p) => p.model_profile_id === profileId);
  if (!profile) return undefined;
  const connection = enabledConnections.get(profile.connection_id);
  if (!connection) return undefined;
  return `${sanitizeId(connection.connection_id)}/${sanitizeModelKey(profile.model_id)}`;
}

export function buildDiagnosticOpenCodeConfig(): OpenCodeConfig {
  return {
    provider: {},
    enabled_providers: [],
    policies: [{ action: "provider.use", resource: "*", effect: "deny" }],
  };
}
import { startCompatibleGateway, type GatewayVision } from "./localModelGateway";


export function selectOpenCodeProfile(catalog: ModelCatalog, selection: string | undefined, saved: unknown, config: TaskConfig): string {
  const candidates = catalog.profiles.filter(profile =>
    catalog.connections.some(connection => connection.enabled && connection.connection_id === profile.connection_id));
  if (selection?.startsWith("profile:")) {
    const id = selection.slice("profile:".length);
    if (candidates.some(profile => profile.model_profile_id === id)) return id;
  } else if (selection && selection !== "auto") {
    const matching = candidates.filter(profile => profile.model_id === selection);
    if (matching.length === 1) return matching[0].model_profile_id;
  } else {
    const id = saved || config.roles?.executor?.model_profile_id;
    if (typeof id === "string" && candidates.some(profile => profile.model_profile_id === id)) return id;
    if (!id && candidates.length === 1) return candidates[0].model_profile_id;
  }
  throw new Error("请选择 Settings 中明确可用的模型");
}

export async function startOpenCodeModel(catalog: ModelCatalog, config: TaskConfig, credentials: Record<string, string>,
  profileId: string, globalUsage: {api_calls?:number; reserved_tokens?:number} = {},
  reserveOnline?: (inputBytes:number,maxOutput:number)=>Promise<void>,
  skillDirectories?: readonly string[], mcp?: NativeMcpConfig, vision?: GatewayVision, request?:typeof fetch,
  analysis?:{reserve:(inputBytes:number,maxOutput:number)=>Promise<void>},
  execution?:{customBudget?:boolean;unlimitedOnline?:boolean;foreground?:boolean;firstActivityMs?:number;idleActivityMs?:number;onContext?:(sample:import("./localModelGateway").ContextSample,context:number,output:number)=>void}) {
  const spec = buildOpenCodeConfig({catalog, config, credentials, selectedProfileId:profileId,skillDirectories,mcp});
  const profile = catalog.profiles.find(item => item.model_profile_id === profileId)!;
  const connection = catalog.connections.find(item => item.connection_id === profile.connection_id)!;
  const providerID = sanitizeId(connection.connection_id);
  const provider = spec.providers![providerID];
  if(vision) {
    provider.models[profile.model_id].capabilities!.input=["text","image"];
    // Electron already normalized the exact payload shown in the preview.
    // Keep native size checks, while avoiding the pinned Windows Photon resize path.
    spec.media={image:{auto_resize:false,max_width:MAX_SIDE,max_height:MAX_SIDE,max_base64_bytes:Math.ceil(MAX_IMAGE_BYTES/3)*4}};
  }
  const limits = provider.models[profile.model_id].limit ?? {};
  const maxOutput = limits.output ?? 2048;
  const budget = config.budget ?? {};
  const online = connection.provider_type === "openai_compatible";
  // Migrated legacy profiles use this reference even when the original endpoint
  // was deliberately anonymous. Explicit per-connection references are different.
  if (online && connection.credential_reference && connection.credential_reference !== "legacy-openai" && !provider.settings.apiKey) {
    throw new Error("当前连接的受保护 API 凭据不可用，请在保存该连接的 Windows 用户账户下检查 Settings。");
  }
  if (online && !reserveOnline) throw new Error("在线模型需要持久化预算服务");
  // Explicit source-run opt-in for a provider account with a hard free-quota stop.
  // Never infer free billing from the model name alone.
  const providerQuotaOnly = !analysis && online && profile.model_id === "qwen4-max" && process.env.LCA_QWEN4_MAX_PROVIDER_QUOTA_ONLY === "1";
  const metered=online&&!providerQuotaOnly&&!execution?.unlimitedOnline;
  const customLocal=!online&&execution?.customBudget;
  const requests=metered?Math.min(budget.api_calls??0,(budget.global_api_calls??0)-(globalUsage.api_calls??0),
    execution?.foreground ? Infinity : 32):
    customLocal?budget.api_calls??null:null;
  const taskTokenCap=budget.api_tokens??0;
  const globalTokenCap=budget.global_api_tokens??0;
  const accountTokensOnly=execution?.foreground && !execution.customBudget && taskTokenCap>0 && globalTokenCap>0;
  const reserveTokens=metered && !accountTokensOnly
    ? Math.min(taskTokenCap,globalTokenCap-(globalUsage.reserved_tokens??0)):
    customLocal?budget.api_tokens??undefined:undefined;
  if (requests!==null && requests<1) throw new Error("本地 API 请求次数预算已用完");
  const taskMs=(budget.task_seconds??600)*1000;
  // Interactive turns honor the saved task budget. Background calls keep
  // their existing ceiling so they cannot occupy the runtime for hours.
  const durationMs=metered ? (execution?.foreground ? taskMs : Math.min(taskMs,600_000))
    : customLocal ? taskMs : null;
  const requestMs=(budget.request_seconds??120)*1000;
  const timeouts=durationMs===null
    ? {firstActivityMs:execution?.firstActivityMs??600_000,idleActivityMs:execution?.idleActivityMs??300_000}
    // Interactive streams may stay active past one wait window. Their turn
    // deadline and configured request/cost caps still apply.
    : metered && execution?.foreground && !execution.customBudget
      ? {firstActivityMs:requestMs,idleActivityMs:requestMs}
      : {requestMs};
  const thinking=connection.provider_type==="ollama"?profile.ollama_thinking:undefined;
  const reasoningEffort=thinking==="on"?"high":thinking==="off"?"none":
    thinking===undefined&&!analysis&&connection.provider_type==="ollama"&&profile.model_id==="qwen3:4b"?"none":undefined;
  const gateway = await startCompatibleGateway(profile.model_id, {baseUrl:provider.settings.baseURL, apiKey:provider.settings.apiKey}, {
    onContext:sample=>execution?.onContext?.(sample,limits.context??32768,maxOutput),
    requests, reserveTokens, inputBytes:modelRequestByteLimit(limits.context??32768,!!vision), maxOutput, durationMs, vision, request,retryConnection:!online,
    ...timeouts,
    temperature: profile.temperature ?? undefined, allowTools: profile.tool_mode !== "none",
    reasoningEffort,
    reserve:analysis?async(inputBytes,maxOutput)=>{
      await analysis.reserve(inputBytes,maxOutput);
      if(online)await reserveOnline!(inputBytes,maxOutput);
    }:online && !providerQuotaOnly ? reserveOnline : undefined,
  });
  provider.settings = {baseURL:`http://127.0.0.1:${gateway.port}/v1`,apiKey:gateway.token};
  return {configContent:JSON.stringify(spec), model:{providerID,id:profile.model_id}, durationMs, deadline:gateway.deadline, close:gateway.close, usage:gateway.usage, online,
    taggedThinking: connection.provider_type === "ollama" && profile.model_id === "qwen3:4b"};
}
