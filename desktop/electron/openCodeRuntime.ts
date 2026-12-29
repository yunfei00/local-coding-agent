import {type ImagePromptFile} from "./visionInput";
import { app } from "electron";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import path from "node:path";
import { EngineEventBridge, type EventSource } from "./engineEventBridge";
import { EngineSessionStore } from "./engineSessionStore";
import { buildOpenCodeConfig } from "./openCodeConfig";
import { OpenCodeSupervisor } from "./openCodeSupervisor";
import {OwnedCleanupError} from "./ownedEngineLifecycle";
import { productionPermissions, type OpenCodePermissionMode } from "./openCodePermissions";
import type {RuntimeVersion} from "./openCodeUpdateManager";

export type OpenCodeRuntimeStatus = {
  available: boolean;
  running: boolean;
  version: string;
  binary?: string;
  reason?: string;
};

// Native file reads can produce media events even in a plain-text turn.
export const MAX_FILE_EVENT_CHARS = 32 * 1024 * 1024;
export const MAX_FILE_CONTEXT_BYTES = 40 * 1024 * 1024;
const VERSION = "2.2.6";
const EXECUTABLE_SHA256 = "98cb0aa854c7c015cf6febafa7afb872c359bfe5a823a526f3b4fd347a9e9677";

export class OpenCodeRuntime implements EventSource {
  private readonly supervisor = new OpenCodeSupervisor();
  private store?: EngineSessionStore;
  private root?: string;
  private temporaryRoot?: string;
  private cwd?: string;
  private configHash?: string;
  private binaryPath?: string;
  private starting?: Promise<void>;
  private stopping?: Promise<void>;
  constructor(private readonly selectedVersion?: ()=>RuntimeVersion | undefined) {}

  binaryAvailable(): boolean {
    return !!this.resolveBinary();
  }

  status(): OpenCodeRuntimeStatus {
    const binary = this.resolveBinary();
    const running = this.supervisor.isRunning();
    return {
      available: !!binary,
      running,
      version: this.selectedVersion?.()?.version ?? VERSION,
      binary: this.binaryPath ?? binary,
      reason: !binary ? "OpenCode runtime not found" : undefined,
    };
  }

  resolveBinary(): string | undefined {
    const selected = this.selectedVersion?.();
    if (selected) return existsSync(selected.binary) ? selected.binary : undefined;
    return this.bundledVersion()?.binary;
  }

  bundledVersion(): RuntimeVersion | undefined {
    const candidates = app.isPackaged
      ? [path.join(process.resourcesPath, "opencode", "opencode.exe")]
      : [
          process.env.LCA_OPENCODE_BINARY?.trim(),
          path.resolve(app.getAppPath(), "../build/opencode-runtime/opencode.exe"),
        ].filter((value): value is string => Boolean(value));
    for (const candidate of candidates) {
      if (existsSync(candidate)) return {version:"v"+VERSION,binary:candidate,sha256:EXECUTABLE_SHA256};
    }
    return undefined;
  }

  async ensureStarted(configContent: string, cwd: string, temporary = false, visual = false, toolProxyEnvironment?:Record<string,string>,
    shellPluginReady?:()=>boolean): Promise<void> {
    if (!path.isAbsolute(cwd)) throw new Error("OpenCode requires an explicit project directory");
    const wantedCwd = path.resolve(cwd);
    const hash = createHash("sha256").update(configContent).update(JSON.stringify(toolProxyEnvironment??{})).digest("hex");
    if (this.starting) await this.starting;
    if (this.stopping) await this.stopping;
    if (!temporary && !this.temporaryRoot && this.supervisor.isRunning() && this.cwd === wantedCwd && this.configHash === hash) return;
    if (this.root || this.temporaryRoot) await this.stop();
    this.starting = this.start(configContent, wantedCwd, hash, temporary,visual,toolProxyEnvironment,shellPluginReady).finally(() => { this.starting = undefined; });
    return this.starting;
  }

  private async start(configContent: string, cwd: string, hash: string, temporary: boolean, visual:boolean,
    toolProxyEnvironment?:Record<string,string>,shellPluginReady?:()=>boolean): Promise<void> {
    const binary = this.resolveBinary();
    if (!binary) throw new Error("OpenCode runtime not found. Install bundled runtime or set LCA_OPENCODE_BINARY.");
    const project = createHash("sha256").update(process.platform === "win32" ? cwd.toLowerCase() : cwd).digest("hex");
    const selected = this.selectedVersion?.() ?? this.bundledVersion()!;
    const number = selected.version.replace(/^v/,"");
    // Keep the bundled data untouched while an independently managed version is active.
    const namespace = number === VERSION ? "opencode-projects" : "opencode-projects-"+selected.version;
    const root = temporary ? await mkdtemp(path.join(app.getPath("temp"), "lca-scheduled-")) :
      path.join(app.getPath("userData"), namespace, project);
    if(temporary) this.temporaryRoot=root;
    this.binaryPath = binary;
    // Retain startup ownership even if readiness/authentication fails.
    this.root = root;
    this.cwd = cwd;
    await this.supervisor.start(binary, root, {
      configContent,
      allowPrompt: true,
      expectedVersion: [number,"v"+number,"opencode v"+number],
      binarySha256: selected.sha256,
      cwd,
      toolProxyEnvironment,
      shellPlugin:Boolean(shellPluginReady),
      maxContextBytes:MAX_FILE_CONTEXT_BYTES,
    });
    if(shellPluginReady){
      const route="/api/plugin?"+new URLSearchParams({"location[directory]":cwd});
      const deadline=performance.now()+12_000;
      let active=false;
      do{
        const {data}=await this.request(route) as {data?:Array<{id:string;state?:{status?:string}}>};
        const plugin=data?.find(item=>item.id==="lca-production-shell");
        if(plugin?.state?.status==="failed")break;
        active=plugin?.state?.status==="active" && shellPluginReady();
        if(!active)await delay(100);
      }while(!active && performance.now()<deadline);
      if(!active)throw new Error("OpenCode Shell 审批准入未通过，执行已停止");
    }
    this.root = root;
    this.cwd = cwd;
    this.configHash = hash;
    const bindingFile = number === VERSION ? "opencode-session-bindings.json" : namespace+"-session-bindings.json";
    this.store = new EngineSessionStore(path.join(temporary?root:app.getPath("userData"), bindingFile));
  }

  async stop(): Promise<void> {
    if (this.stopping) return this.stopping;
    if (this.starting) await this.starting.catch(() => {});
    this.stopping = (async () => {
      try {
        await this.supervisor.stop();
        if(this.temporaryRoot) {
          await rm(this.temporaryRoot,{recursive:true,force:true,maxRetries:2,retryDelay:100});
          this.temporaryRoot=undefined;
        }
        this.root = undefined; this.cwd = undefined; this.configHash = undefined; this.store = undefined;
      } catch(error) {
        throw error instanceof OwnedCleanupError?error:new OwnedCleanupError(["OpenCode runtime"]);
      }
      finally { this.stopping = undefined; }
    })();
    return this.stopping;
  }

  bindings(): EngineSessionStore {
    if (!this.store) throw new Error("OpenCode runtime not started");
    return this.store;
  }

  savedBindings(): EngineSessionStore {
    const version=(this.selectedVersion?.() ?? this.bundledVersion())?.version.replace(/^v/,"");
    const filename=version && version!==VERSION ? "opencode-projects-v"+version+"-session-bindings.json" : "opencode-session-bindings.json";
    return new EngineSessionStore(path.join(app.getPath("userData"),filename));
  }

  async request(route: string, method = "GET", body?: unknown): Promise<unknown> {
    return this.supervisor.request(route, method, body);
  }

  async events(signal: AbortSignal): Promise<Response> {
    return this.supervisor.events(signal);
  }

  async createSession(title: string, projectRoot: string, threadId: string, mode: OpenCodePermissionMode, mcpActions: readonly string[] = []): Promise<string> {
    const result = await this.request("/api/session", "POST", {
      title, location:{directory:projectRoot}, permissions:productionPermissions(mode,mcpActions),
    }) as { data?: { id?: string; location?:{directory?:string} } };
    const id = result?.data?.id;
    if (!id) throw new Error("Missing OpenCode session ID");
    if (!result.data?.location?.directory || path.relative(projectRoot,result.data.location.directory) !== "") {
      throw new Error("OpenCode created session outside the registered workspace");
    }
    const binding = { threadId, engine: "opencode" as const, sessionId: id, projectRoot };
    const existing = await this.bindings().get(threadId).catch(() => undefined);
    if (existing) await this.bindings().rebind(binding);
    else await this.bindings().bind(binding);
    return id;
  }

  async listMcpServers(projectRoot: string): Promise<Array<{name:string;status:string;error?:string;title?:string}>> {
    const result=await this.request("/api/mcp?"+new URLSearchParams({"location[directory]":projectRoot}).toString()) as {data?:unknown};
    if(!Array.isArray(result.data))throw new Error("OpenCode MCP 状态响应无效");
    return result.data.map((item:unknown)=>{
      const row=item as {name?:unknown;status?:{status?:unknown;error?:unknown};title?:unknown};
      if(typeof row?.name!=="string"||typeof row.status?.status!=="string")throw new Error("OpenCode MCP 状态项无效");
      return {
        name:row.name,
        status:row.status.status,
        ...(typeof row.status.error==="string" ? {error:row.status.error.slice(0,2000)} : {}),
        ...(typeof row.title==="string" ? {title:row.title.slice(0,200)} : {}),
      };
    });
  }

  async waitForRegisteredMcpServers(projectRoot: string, expected: ReadonlySet<string>, signal?: AbortSignal) {
    const deadline = performance.now() + 5000;
    const terminal = new Set(["connected", "failed", "needs_auth", "disabled"]);
    while (true) {
      signal?.throwIfAborted();
      const inventory = await this.listMcpServers(projectRoot);
      signal?.throwIfAborted();
      if (inventory.some(server => !expected.has(server.name))) throw new Error("发现未登记的原生 MCP 服务，已阻止任务");
      // The registration API acknowledges the configuration before the server's handshake.
      const settled = inventory.length === expected.size && inventory.every(server => terminal.has(server.status));
      const remaining = deadline - performance.now();
      if (settled || remaining <= 0) return inventory;
      await delay(Math.min(remaining, 150), undefined, { signal });
    }
  }

  /**
   * Register the managed MCP servers for this runtime's project through the
   * authenticated loopback API. Credentials travel over the authenticated
   * connection and are never written into the runtime configuration or its
   * process environment.
   */
  async registerMcpServers(projectRoot: string, servers: Record<string, unknown>): Promise<void> {
    const query = "?"+new URLSearchParams({"location[directory]":projectRoot}).toString();
    for (const [name, config] of Object.entries(servers)) {
      if (!/^mcp_[a-zA-Z0-9_-]{1,80}$/.test(name)) throw new Error("无效 MCP 服务名");
      await this.request("/api/experimental/mcp/"+encodeURIComponent(name)+query, "PUT", {config});
    }
  }

  async removeMcpServer(projectRoot: string, name: string): Promise<void> {
    const query = "?"+new URLSearchParams({"location[directory]":projectRoot}).toString();
    await this.request("/api/experimental/mcp/"+encodeURIComponent(name)+query, "DELETE");
  }

  async mcpResources(projectRoot: string): Promise<{resources:unknown[];templates:unknown[]}> {
    const result = await this.request("/api/mcp/resource?"+new URLSearchParams({"location[directory]":projectRoot}).toString()) as {data?:{resources?:unknown;templates?:unknown}};
    return {
      resources: Array.isArray(result.data?.resources) ? result.data!.resources! : [],
      templates: Array.isArray(result.data?.templates) ? result.data!.templates! : [],
    };
  }

  /** Native skill inventory for the project: proves which skills the runtime really discovered. */
  async listSkills(projectRoot: string): Promise<Array<{id:string;name:string;path:string}>> {
    const result = await this.request("/api/skill?"+new URLSearchParams({"location[directory]":projectRoot}).toString()) as {data?:unknown};
    if (!Array.isArray(result.data)) throw new Error("OpenCode Skills 响应无效");
    return result.data.map((item:unknown)=>{
      const row = item as {id?:unknown;name?:unknown;path?:unknown};
      if (typeof row?.id !== "string" || typeof row.name !== "string") throw new Error("OpenCode Skills 项无效");
      return {id:row.id, name:row.name, path:typeof row.path==="string" ? row.path : ""};
    });
  }

  async getSession(sessionId: string): Promise<unknown> {
    return this.request("/api/session/" + encodeURIComponent(sessionId));
  }

  async updatePermissions(sessionId: string, mode: OpenCodePermissionMode, mcpActions: readonly string[] = []): Promise<void> {
    await this.request("/api/session/" + encodeURIComponent(sessionId), "PATCH", { permissions: productionPermissions(mode,mcpActions) });
  }

  async selectModel(sessionId: string, model: {id:string;providerID:string}): Promise<void> {
    await this.request("/api/session/" + encodeURIComponent(sessionId) + "/model", "POST", {model});
  }

  async prompt(sessionId: string, text: string, message?:{id:string;steer?:boolean;files?:ImagePromptFile[]}): Promise<void> {
    await this.request("/api/session/" + encodeURIComponent(sessionId) + "/prompt", "POST", {
      text, ...(message ? {id:message.id} : {}), ...(message?.steer ? {delivery:"steer",resume:false} : {}),
      ...(message?.files?.length ? {files:message.files} : {}),
    });
  }

  async sessionContext(sessionId:string):Promise<unknown> {
    return this.request("/api/session/" + encodeURIComponent(sessionId) + "/context");
  }

  async interrupt(sessionId: string): Promise<unknown> {
    return this.request("/api/session/" + encodeURIComponent(sessionId) + "/interrupt", "POST");
  }

  async replyPermission(sessionId: string, requestId: string, reply: "once" | "always" | "reject"): Promise<unknown> {
    return this.request("/api/session/" + encodeURIComponent(sessionId) + "/permission/" + encodeURIComponent(requestId) + "/reply", "POST", { decision: reply });
  }

  async deleteSession(sessionId: string): Promise<void> {
    await this.request("/api/session/" + encodeURIComponent(sessionId), "DELETE");
  }

  bridge(retries = 3,visual=false): EngineEventBridge {
    return new EngineEventBridge(this, retries,MAX_FILE_EVENT_CHARS);
  }
}

export function buildConfigFromCatalog(catalog: unknown, config: unknown, credentials: Record<string, string>, selectedProfileId?: string | null): string {
  return JSON.stringify(buildOpenCodeConfig({
    catalog: catalog as any,
    config: config as any,
    credentials,
    selectedProfileId,
  }));
}
