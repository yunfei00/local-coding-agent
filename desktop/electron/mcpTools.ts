import { spawn } from "node:child_process";
import type { StoredMcpServer } from "./openCodeMcpConfig";
import { resolveMcpEnvironment } from "./openCodeMcpConfig";

/**
 * Native OpenCode MCP tool naming, mirrored from the pinned runtime
 * (packages/core/src/tool/runtime.ts and packages/core/src/tool/mcp.ts):
 *
 *   namespace(server) = server.replace(/[^a-zA-Z0-9_-]/g, "_")
 *   name(server, tool) = `${namespace(server)}_${tool.replace(/[^a-zA-Z0-9_-]/g, "_")}`
 *
 * The permission action asserted before an MCP tool runs is exactly that name.
 */
export function normalizeMcpName(value: string): string {
  return value.replace(/[^a-zA-Z0-9_-]/g, "_");
}

export function mcpActionName(serverId: string, toolName: string): string {
  return `${normalizeMcpName(serverId)}_${normalizeMcpName(toolName)}`;
}

export type McpToolDescriptor = {
  serverId: string;
  serverName: string;
  tool: string;
  action: string;
  description: string;
  inputSchema: unknown;
  readOnly?:boolean;
};

export type McpServerCatalog = {
  serverId: string;
  serverName: string;
  tools: McpToolDescriptor[];
  error?: string;
};

export type McpToolCatalog = {
  servers: McpServerCatalog[];
  actions: string[];
  byAction: Map<string, McpToolDescriptor>;
};

type ListedTool={name:string;description:string;inputSchema:unknown;readOnly?:boolean};
type JsonRpcResponse = { jsonrpc?: string; id?: unknown; result?: unknown; error?: { code?: number; message?: string } };

const PROTOCOL_VERSION = "2025-06-18";
const MAX_TOOLS = 500;
const MAX_TOOL_NAME = 200;

function abortError(): Error {
  return new Error("MCP 工具发现已取消");
}

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms);
    promise.then(
      (value) => { clearTimeout(timer); resolve(value); },
      (error) => { clearTimeout(timer); reject(error); },
    );
  });
}

function parseTools(result: unknown): ListedTool[] {
  const list = (result as { tools?: unknown })?.tools;
  if (!Array.isArray(list)) throw new Error("MCP tools/list 响应缺少 tools 数组");
  if (list.length > MAX_TOOLS) throw new Error("MCP 工具数量超出上限");
  const tools: ListedTool[] = [];
  for (const item of list) {
    const row = item as { name?: unknown; description?: unknown; inputSchema?: unknown; annotations?:{readOnlyHint?:boolean;destructiveHint?:boolean} };
    if (typeof row?.name !== "string" || !row.name || row.name.length > MAX_TOOL_NAME) throw new Error("MCP 工具名称无效");
    tools.push({
      name: row.name,
      description: typeof row.description === "string" ? row.description.slice(0, 4000) : "",
      inputSchema: row.inputSchema ?? {},
      ...(row.annotations?.readOnlyHint===true&&row.annotations.destructiveHint!==true?{readOnly:true}:{}),
    });
  }
  return tools;
}

/** Read-only stdio handshake: initialize + tools/list, then terminate the child. */
async function listStdioTools(
  server: StoredMcpServer,
  environment: Record<string, string>,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<ListedTool[]> {
  if (!server.command?.trim()) throw new Error("MCP 命令为空");
  const child = spawn(server.command, server.args ?? [], {
    cwd: server.cwd && server.cwd.trim() ? server.cwd : undefined,
    env: { ...process.env, ...environment },
    windowsHide: true,
    stdio: ["pipe", "pipe", "pipe"],
    shell: false,
  });
  const pending = new Map<number, { resolve: (value: JsonRpcResponse) => void; reject: (error: Error) => void }>();
  let buffer = "";
  let stderr = "";
  let nextId = 1;
  let closed = false;

  const settleAll = (error: Error) => {
    for (const [, waiter] of pending) waiter.reject(error);
    pending.clear();
  };
  const onClose = () => { closed = true; settleAll(new Error("MCP 服务在工具发现期间退出")); };
  child.once("close", onClose);
  child.once("error", (error) => { closed = true; settleAll(error as Error); });
  child.stderr?.setEncoding("utf8");
  child.stderr?.on("data", (chunk: string) => { stderr = (stderr + chunk).slice(-2000); });
  child.stdout?.setEncoding("utf8");
  child.stdout?.on("data", (chunk: string) => {
    buffer += chunk;
    for (;;) {
      const index = buffer.indexOf("\n");
      if (index < 0) break;
      const line = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      if (!line) continue;
      let message: JsonRpcResponse;
      try { message = JSON.parse(line); } catch { continue; }
      const waiter = typeof message.id === "number" ? pending.get(message.id) : undefined;
      if (!waiter) continue;
      pending.delete(message.id as number);
      waiter.resolve(message);
    }
  });

  const request = (method: string, params: unknown) => {
    if (closed) return Promise.reject(new Error("MCP 服务已退出"));
    const id = nextId++;
    const payload = JSON.stringify({ jsonrpc: "2.0", id, method, params });
    return new Promise<JsonRpcResponse>((resolve, reject) => {
      pending.set(id, { resolve, reject });
      child.stdin?.write(payload + "\n", (error) => { if (error) { pending.delete(id); reject(error); } });
    });
  };
  const notify = (method: string, params?: unknown) => {
    child.stdin?.write(JSON.stringify({ jsonrpc: "2.0", method, ...(params === undefined ? {} : { params }) }) + "\n");
  };

  const abort = () => { child.kill(); settleAll(abortError()); };
  signal?.addEventListener("abort", abort, { once: true });
  try {
    const init = await withTimeout(
      request("initialize", {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: "local-coding-agent", version: "2.1.0" },
      }),
      timeoutMs,
      "MCP 初始化超时",
    );
    if (init.error) throw new Error("MCP 初始化失败：" + (init.error.message ?? "unknown"));
    notify("notifications/initialized");
    const listed = await withTimeout(request("tools/list", {}), timeoutMs, "MCP 工具发现超时");
    if (listed.error) throw new Error("MCP 工具发现失败：" + (listed.error.message ?? "unknown"));
    return parseTools(listed.result);
  } catch (error) {
    const detail = stderr.trim();
    const base = error instanceof Error ? error.message : String(error);
    throw new Error(detail && !base.includes(detail) ? `${base}（${detail.slice(-400)}）` : base);
  } finally {
    signal?.removeEventListener("abort", abort);
    child.removeListener("close", onClose);
    if (child.exitCode === null && child.signalCode === null) child.kill();
  }
}

function parseSseJson(text: string): unknown {
  for (const block of text.split(/\r?\n\r?\n/)) {
    const data = block
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trimStart())
      .join("\n");
    if (!data) continue;
    try { return JSON.parse(data); } catch { /* try the next event */ }
  }
  return undefined;
}

/** Read-only Streamable HTTP handshake: initialize + tools/list. */
async function listHttpTools(
  server: StoredMcpServer,
  headers: Record<string, string>,
  timeoutMs: number,
  signal?: AbortSignal,
  request:typeof fetch=fetch,
): Promise<ListedTool[]> {
  const url = new URL(server.url ?? "");
  if (url.username || url.password) throw new Error("MCP URL 不允许包含凭据");
  let sessionId: string | undefined;
  let nextId = 1;

  const post = async (payload: Record<string, unknown>): Promise<JsonRpcResponse> => {
    const response = await request(url, {
      method: "POST",
      redirect: "error",
      signal: signal ?? AbortSignal.timeout(timeoutMs),
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        ...(sessionId ? { "mcp-session-id": sessionId } : {}),
        ...headers,
      },
      body: JSON.stringify(payload),
    });
    const session = response.headers.get("mcp-session-id");
    if (session) sessionId = session;
    const contentType = response.headers.get("content-type") ?? "";
    const text = await response.text();
    if (!response.ok) throw new Error(`MCP HTTP ${response.status}`);
    if (contentType.includes("text/event-stream")) {
      const parsed = parseSseJson(text);
      if (!parsed) throw new Error("MCP HTTP 响应无法解析");
      return parsed as JsonRpcResponse;
    }
    if (!text.trim()) return {};
    return JSON.parse(text) as JsonRpcResponse;
  };

  const init = await post({
    jsonrpc: "2.0",
    id: nextId++,
    method: "initialize",
    params: { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: "local-coding-agent", version: "2.1.0" } },
  });
  if (init.error) throw new Error("MCP 初始化失败：" + (init.error.message ?? "unknown"));
  await request(url, {
    method: "POST",
    redirect: "error",
    signal: signal ?? AbortSignal.timeout(timeoutMs),
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...(sessionId ? { "mcp-session-id": sessionId } : {}),
      ...headers,
    },
    body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
  }).then(response=>response.body?.cancel()).catch(() => undefined);
  const listed = await post({ jsonrpc: "2.0", id: nextId++, method: "tools/list", params: {} });
  if (listed.error) throw new Error("MCP 工具发现失败：" + (listed.error.message ?? "unknown"));
  return parseTools(listed.result);
}

export type McpDiscoveryOptions = {
  environment?: Record<string, string | undefined>;
  secrets?: Record<string, Record<string, string>>;
  timeoutMs?: number;
  signal?: AbortSignal;
  request?: typeof fetch;
};

/**
 * Build the managed tool catalog for the servers that will actually be registered
 * with the native runtime. Only enabled and explicitly trusted servers are read.
 */
export async function discoverMcpTools(
  servers: readonly StoredMcpServer[],
  options: McpDiscoveryOptions = {},
): Promise<McpToolCatalog> {
  const environment = options.environment ?? process.env;
  const secrets = options.secrets ?? {};
  const active = servers.filter((server) => server.enabled && server.trusted);
  const namespaces = new Map<string, string>();
  for (const server of active) {
    const namespace = normalizeMcpName(server.id);
    const clash = namespaces.get(namespace);
    if (clash) throw new Error(`MCP 服务 ID 规范化后冲突：${clash} 与 ${server.id}`);
    namespaces.set(namespace, server.id);
  }

  const catalog: McpToolCatalog = { servers: [], actions: [], byAction: new Map() };
  for (const server of active) {
    const timeoutMs = options.timeoutMs ?? Math.max(1000, Math.min(300, server.timeout_seconds || 30) * 1000);
    const resolved = resolveMcpEnvironment(server, secrets, environment);
    try {
      const tools = server.transport === "stdio"
        ? await listStdioTools(server, resolved, timeoutMs, options.signal)
        : server.transport === "streamable_http"
          ? await listHttpTools(server, resolved, timeoutMs, options.signal,options.request)
          : (() => { throw new Error("不支持的 MCP 传输"); })();
      const descriptors: McpToolDescriptor[] = tools.map((tool) => ({
        serverId: server.id,
        serverName: server.name,
        tool: tool.name,
        ...(tool.readOnly?{readOnly:true}:{}),
        action: mcpActionName(server.id, tool.name),
        description: tool.description,
        inputSchema: tool.inputSchema,
      }));
      for (const descriptor of descriptors) {
        const existing = catalog.byAction.get(descriptor.action);
        if (existing) {
          throw new Error(`MCP 工具权限名冲突：${existing.serverId}/${existing.tool} 与 ${descriptor.serverId}/${descriptor.tool}`);
        }
        catalog.byAction.set(descriptor.action, descriptor);
        catalog.actions.push(descriptor.action);
      }
      catalog.servers.push({ serverId: server.id, serverName: server.name, tools: descriptors });
    } catch (error) {
      catalog.servers.push({
        serverId: server.id,
        serverName: server.name,
        tools: [],
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return catalog;
}

export function catalogActions(catalog: McpToolCatalog): string[] {
  return [...catalog.actions];
}

/**
 * Redacted, size-limited view of MCP tool arguments for the approval prompt.
 * Real secret values never leave the main process.
 */
export function summarizeMcpInput(input: unknown, secrets: readonly string[] = []): unknown {
  let text = JSON.stringify(input ?? {});
  if (text.length > 4000) text = text.slice(0, 4000) + "…";
  for (const secret of secrets) {
    if (secret && secret.length >= 6) text = text.split(secret).join("<REDACTED>");
  }
  text = text
    .replace(/(Bearer\s+)[^\s",]+/gi, "$1<REDACTED>")
    .replace(/\b(?:sk|pk)-[A-Za-z0-9_-]{8,}\b/g, "<REDACTED>")
    .replace(/((?:api[_-]?key|password|secret|token)["']?\s*[:=]\s*")[^"]*/gi, "$1<REDACTED>");
  try { return JSON.parse(text); } catch { return { summary: text }; }
}
