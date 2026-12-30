export type RoleProfile = {route: string; model: string; model_profile_id?: string; context_window: number | null; output_limit: number | null; tool_mode: string; input_price: number | null; output_price: number | null};
export type TaskConfig = {strategy: string; roles: Record<string, RoleProfile>; budget: Record<string, number | null>; verification_commands: string[]; verification_level?:string; gui_verification?: Record<string, unknown> | null; vision_profile_id?:string|null};
export type Connection = {connection_id: string; display_name: string; provider_type: "ollama" | "openai_compatible"; base_url: string; credential_reference: string | null; enabled: boolean};
export type ModelProfile = {model_profile_id: string; connection_id: string; model_id: string; display_name: string; context_window?: number | null; max_output_tokens?: number | null; temperature?: number | null; pricing?: {input_price?: number; output_price?: number} | null; tool_mode?: string; supports_vision?: boolean; ollama_thinking?:"auto"|"on"|"off"};
export type ModelCatalog = {connections: Connection[]; profiles: ModelProfile[]};
export function defaultModelOutput(providerType: Connection['provider_type']): number | null {
  return providerType === 'openai_compatible' ? 8192 : null;
}
export const MIN_MODEL_CONTEXT = 1024;
export const MAX_MODEL_OUTPUT = 131072;
export const MODEL_OUTPUT_PRESETS = [1024, 4096, 8192, 16384, 32768, 65536, 131072] as const;
export const MAX_MODEL_CONTEXT = 1048576;
export const MODEL_CONTEXT_PRESETS = [16384, 32768, 65536, 131072, 262144, 524288, 1000000, 1048576] as const;

export function validateModelOutputLimits(catalog: ModelCatalog): void {
  for (const profile of catalog.profiles) {
    const context = profile.context_window;
    if (context != null && (!Number.isSafeInteger(context) || context < MIN_MODEL_CONTEXT || context > MAX_MODEL_CONTEXT)) {
      throw new Error(`${profile.display_name}：上下文容量必须是 1024–1048576 的整数，或留空使用默认配置。`);
    }
    if (context != null && profile.max_output_tokens != null && profile.max_output_tokens >= context) {
      throw new Error(`${profile.display_name}：单次输出上限必须小于上下文容量。`);
    }
    const value = profile.max_output_tokens;
    if (value != null && (!Number.isInteger(value) || value < 64 || value > MAX_MODEL_OUTPUT)) {
      throw new Error(`${profile.display_name}：单次输出上限必须是 64–131072 的整数。Ollama 可留空使用服务端默认值。`);
    }
  }
}
export function codingOutputProfile(profile: ModelProfile): ModelProfile {
  return {...profile, max_output_tokens:Math.max(profile.max_output_tokens ?? 1024,8192)};
}
// Explicit opt-in for saved small budgets; keep cost caps, retries and model bindings.
export function longTaskBudget(config: TaskConfig): TaskConfig {
  const floors: Record<string, number> = {api_calls:200, api_tokens:10000000,
    global_api_calls:2000, global_api_tokens:100000000, task_seconds:7200};
  return {...config, budget:{...config.budget, ...Object.fromEntries(
    Object.entries(floors).map(([key, value]) => [key, Math.max(config.budget[key] ?? 0, value)]))}};
}
// Send deliberate field edits only. Unchanged cached defaults must never shadow
// Settings saved while the Task panel was open (including role bindings/zeros).
export function taskConfigOverrides(saved: TaskConfig, edited: TaskConfig): Record<string, unknown> {
  const changes: Record<string, unknown> = {};
  if (saved.strategy !== edited.strategy) changes.strategy = edited.strategy;
  if (saved.verification_level !== edited.verification_level) changes.verification_level = edited.verification_level;
  if (saved.vision_profile_id !== edited.vision_profile_id) changes.vision_profile_id = edited.vision_profile_id;
  if (JSON.stringify(saved.gui_verification) !== JSON.stringify(edited.gui_verification)) changes.gui_verification = edited.gui_verification;
  if (JSON.stringify(saved.verification_commands) !== JSON.stringify(edited.verification_commands)) changes.verification_commands = edited.verification_commands;
  const budget = Object.fromEntries(Object.entries(edited.budget).filter(([key,value]) => saved.budget[key] !== value));
  if (Object.keys(budget).length) changes.budget = budget;
  const roles: Record<string, unknown> = {};
  for (const [role, profile] of Object.entries(edited.roles)) {
    const patch = Object.fromEntries(Object.entries(profile).filter(([key,value]) => saved.roles[role]?.[key as keyof RoleProfile] !== value));
    if (Object.keys(patch).length) roles[role] = patch;
  }
  if (Object.keys(roles).length) changes.roles = roles;
  return changes;
}
export function connectionLabel(connection: Connection): string {
  const kind=connection.provider_type==="ollama"?"Ollama":"兼容 API";
  return connection.display_name===kind?kind:`${connection.display_name} · ${kind}`;
}
export function modelLabel(catalog: ModelCatalog, model: ModelProfile): string {
  const connection = catalog.connections.find(c => c.connection_id === model.connection_id);
  const service=connection?connectionLabel(connection):model.connection_id;
  const label=`${model.display_name || model.model_id} · ${service}`;
  const duplicate=catalog.profiles.some(p=>p.model_profile_id!==model.model_profile_id &&
    p.display_name===model.display_name && (p.connection_id===model.connection_id ||
      catalog.connections.some(c=>c.connection_id===p.connection_id && connectionLabel(c)===service)));
  return duplicate?`${label} · ${model.model_id} · ${model.model_profile_id}`:label;
}
