import { describe, expect, it, vi } from "vitest";
import { OpenCodeRuntime } from "./openCodeRuntime";
// This suite exercises runtime coordination, not Electron's native app APIs.
vi.mock("electron",()=>({app:{}}));

describe("OpenCode production admission", () => {
  it("keeps production execution available when binary exists (RC2)", async () => {
    const runtime = new OpenCodeRuntime();
    vi.spyOn(runtime, "resolveBinary").mockReturnValue("opencode.exe");
    expect(runtime.status()).toMatchObject({ available: true, running: false });
  });

  it("waits for the native MCP handshake while preserving known failures", async () => {
    const runtime = new OpenCodeRuntime();
    const failed = {name:"mcp_other",status:"failed"};
    const connected = {name:"mcp_fixture",status:"connected"};
    const list = vi.spyOn(runtime,"listMcpServers").mockResolvedValueOnce([failed]).mockResolvedValue([connected,failed]);
    await expect(runtime.waitForRegisteredMcpServers("project",new Set(["mcp_fixture","mcp_other"]))).resolves.toEqual([connected,failed]);
    expect(list).toHaveBeenCalledTimes(2);
  });

  it("fails closed for an unmanaged MCP service and respects cancellation", async () => {
    const runtime = new OpenCodeRuntime();
    const list = vi.spyOn(runtime,"listMcpServers").mockResolvedValue([{name:"mcp_unmanaged",status:"connected"}]);
    await expect(runtime.waitForRegisteredMcpServers("project",new Set(["mcp_fixture"]))).rejects.toThrow("未登记");
    const cancel = new AbortController();
    cancel.abort();
    await expect(runtime.waitForRegisteredMcpServers("project",new Set(),cancel.signal)).rejects.toMatchObject({name:"AbortError"});
    expect(list).toHaveBeenCalledTimes(1);
  });
});

describe("Runtime cleanup ownership",()=>{
  it("retains root, cwd and store on unconfirmed exit, and clears only after retry proof",async()=>{
    const runtime=new OpenCodeRuntime();
    const state=runtime as unknown as {root?:string;cwd?:string;configHash?:string;store?:object;supervisor:{stop:()=>Promise<void>}};
    state.root="persistent";state.cwd="workspace";state.configHash="config";state.store={};
    const stop=vi.spyOn(state.supervisor,"stop").mockRejectedValueOnce(new Error("unconfirmed")).mockResolvedValue(undefined);
    await expect(runtime.stop()).rejects.toThrow("OpenCode runtime");
    expect(state.root).toBe("persistent");expect(state.cwd).toBe("workspace");expect(state.store).toBeDefined();
    await runtime.stop();
    expect(stop).toHaveBeenCalledTimes(2);
    expect(state.root).toBeUndefined();expect(state.cwd).toBeUndefined();expect(state.store).toBeUndefined();
  });
});
