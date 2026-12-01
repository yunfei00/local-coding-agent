export type StoredMcpServer = {
  id: string; name: string; transport: string; command?: string | null; args?: string[]; url?: string | null;
  cwd?: string | null; env?: Record<string, string>; secret_env_keys?: string[]; enabled: boolean; trusted: boolean;
  timeout_seconds: number; scope?: "global" | "project"; project_id?: string | null;
};
type Timeout = { startup: number; catalog: number; execution: number };
export type NativeLocalMcpServer = {
  type: "local"; command: string[]; environment?: Record<string, string>; cwd?: string;
  timeout: Timeout; codemode: false; pool: false;
};
export type NativeRemoteMcpServer = {
  type: "remote"; url: string; headers?: Record<string, string>; oauth: false;
  timeout: Timeout; codemode: false; pool: false;
};
export type NativeMcpServer = NativeLocalMcpServer | NativeRemoteMcpServer;
export type NativeMcpConfig = { servers: Record<string, NativeMcpServer> };

const ENV_REFERENCE = /\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g;

/** Resolve `${VAR}` references and protected secrets into the environment handed to the server. */
export function resolveMcpEnvironment(
  row: Pick<StoredMcpServer, "id" | "env" | "secret_env_keys">,
  secrets: Record<string, Record<string, string>>,
  environment: Record<string, string | undefined> = {},
): Record<string, string> {
  const values: Record<string, string> = Object.create(null);
  for (const [key, value] of Object.entries(row.env ?? {})) {
    values[key] = value.replace(ENV_REFERENCE, (_, name: string) => {
      const resolved = environment[name];
      if (resolved === undefined) throw new Error("MCP 环境变量缺失：" + name);
      return resolved;
    });
  }
  for (const key of row.secret_env_keys ?? []) {
    const value = secrets[row.id]?.[key] ?? environment[key];
    if (!value) throw new Error("MCP 凭据未配置：" + key);
    values[key] = value;
  }
  return values;
}

/** Convert one stored row into the native OpenCode `Mcp.ServerConfig` shape. */
export function toNativeServerConfig(
  row: StoredMcpServer,
  secrets: Record<string, Record<string, string>>,
  environment: Record<string, string | undefined> = {},
): NativeMcpServer {
  if (!/^mcp_[a-zA-Z0-9_-]{1,80}$/.test(row.id)) throw new Error("无效 MCP ID");
  if (!Number.isFinite(row.timeout_seconds) || row.timeout_seconds <= 0 || row.timeout_seconds > 300) throw new Error("无效 MCP 超时");
  const ms = Math.max(1, Math.round(row.timeout_seconds * 1000));
  const common = { timeout: { startup: ms, catalog: ms, execution: ms }, codemode: false as const, pool: false as const };
  const values = resolveMcpEnvironment(row, secrets, environment);
  if (row.transport === "stdio") {
    if (!row.command?.trim() || row.command.includes("\0")) throw new Error("无效 MCP 命令");
    const cwd = row.cwd?.trim();
    return {
      ...common, type: "local", command: [row.command, ...(row.args ?? [])],
      ...(Object.keys(values).length ? { environment: values } : {}),
      ...(cwd ? { cwd } : {}),
    };
  }
  if (row.transport === "streamable_http") {
    const url = new URL(row.url ?? "");
    if (url.username || url.password || url.hash || !(url.protocol === "https:" || (url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)))) {
      throw new Error("MCP 远程连接要求 HTTPS 或本地 HTTP");
    }
    for (const key of url.searchParams.keys()) if (/authorization|token|secret|password|credential|api.?key/i.test(key)) throw new Error("MCP URL 不允许凭据");
    for (const [key, value] of Object.entries(values)) {
      if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(key) || /[\r\n]/.test(value)) throw new Error("无效 MCP HTTP 请求头");
    }
    return { ...common, type: "remote", url: url.href, headers: values, oauth: false };
  }
  throw new Error("不支持的 MCP 传输");
}

export function buildNativeMcpConfig(
  rows: readonly StoredMcpServer[],
  secrets: Record<string, Record<string, string>>,
  environment: Record<string, string | undefined> = {},
): NativeMcpConfig {
  const servers: Record<string, NativeMcpServer> = Object.create(null);
  for (const row of rows) {
    if (!row.enabled || !row.trusted) continue;
    if (Object.hasOwn(servers, row.id)) throw new Error("无效或重复 MCP ID");
    servers[row.id] = toNativeServerConfig(row, secrets, environment);
  }
  return { servers };
}

/** Servers that may run for the given project: global rows plus rows bound to that project. */
export function serversForProject(rows: readonly StoredMcpServer[], projectId: string | null | undefined): StoredMcpServer[] {
  const wanted = projectId ?? "";
  return rows.filter((row) => (row.scope ?? "global") === "global" || (row.project_id ?? "") === wanted);
}
