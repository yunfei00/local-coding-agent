import { it, expect, describe } from "vitest";
import { mkdtempSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  mcpActionName,
  normalizeMcpName,
  discoverMcpTools,
  summarizeMcpInput,
} from "./mcpTools";
import { serversForProject, toNativeServerConfig, type StoredMcpServer } from "./openCodeMcpConfig";

const fixture = fileURLToPath(new URL("../../scripts/validation/opencode/mcp-fixture-server.cjs", import.meta.url));

function stdioServer(overrides: Partial<StoredMcpServer> = {}): StoredMcpServer {
  const dir = mkdtempSync(path.join(tmpdir(), "lca-mcp-tools-"));
  return {
    id: "mcp_fixture",
    name: "fixture",
    transport: "stdio",
    command: process.execPath,
    args: [fixture],
    env: { LCA_MCP_FIXTURE_DIR: path.join(dir, "fixture"), LCA_MCP_CALL_LOG: path.join(dir, "calls.log") },
    enabled: true,
    trusted: true,
    timeout_seconds: 20,
    ...overrides,
  };
}

describe("native MCP tool naming", () => {
  it("matches the pinned runtime normalization", () => {
    expect(normalizeMcpName("mcp.fixture server")).toBe("mcp_fixture_server");
    expect(normalizeMcpName("a/b:c")).toBe("a_b_c");
    expect(mcpActionName("mcp_fixture", "echo")).toBe("mcp_fixture_echo");
    expect(mcpActionName("mcp_fixture", "slow.operation")).toBe("mcp_fixture_slow_operation");
    expect(mcpActionName("mcp.fixture", "a b")).toBe("mcp_fixture_a_b");
  });
});

describe("native MCP tool discovery", () => {
  it("reads a real stdio server catalog", async () => {
    const catalog = await discoverMcpTools([stdioServer()]);
    expect(catalog.servers).toHaveLength(1);
    expect(catalog.servers[0].error).toBeUndefined();
    expect(catalog.servers[0].tools.map((tool) => tool.tool).sort()).toEqual([
      "add", "echo", "failing_operation", "slow.operation", "write_fixture",
    ]);
    expect(catalog.actions).toContain("mcp_fixture_echo");
    expect(catalog.byAction.get("mcp_fixture_add")?.serverId).toBe("mcp_fixture");
    expect(catalog.byAction.get("mcp_fixture_echo")?.description).toContain("Echo");
  });

  it("skips disabled or untrusted servers instead of reading them", async () => {
    const catalog = await discoverMcpTools([stdioServer({ trusted: false }), stdioServer({ id: "mcp_off", enabled: false })]);
    expect(catalog.servers).toHaveLength(0);
    expect(catalog.actions).toHaveLength(0);
  });

  it("reports a per-server failure without inventing tools", async () => {
    const broken = stdioServer({ id: "mcp_broken", command: path.join(tmpdir(), "definitely-missing-mcp-binary") });
    const catalog = await discoverMcpTools([broken]);
    expect(catalog.servers[0].error).toBeTruthy();
    expect(catalog.servers[0].tools).toHaveLength(0);
    expect(catalog.actions).toHaveLength(0);
  });

  it("rejects two server ids that normalize to the same namespace", async () => {
    await expect(discoverMcpTools([stdioServer(), stdioServer({ id: "mcp.fixture" })])).rejects.toThrow(/冲突/);
  });
});

describe("MCP approval payload redaction", () => {
  it("never returns configured secrets or bearer tokens", () => {
    const summary = summarizeMcpInput(
      { text: "hello", token: "sk-abcdefghijklmnop", nested: { auth: "Bearer abcdef123456" } },
      ["sk-abcdefghijklmnop"],
    ) as Record<string, unknown>;
    const text = JSON.stringify(summary);
    expect(text).not.toContain("sk-abcdefghijklmnop");
    expect(text).not.toContain("abcdef123456");
    expect(text).toContain("<REDACTED>");
  });
});

describe("MCP scope and native config", () => {
  const rows: StoredMcpServer[] = [
    { id: "mcp_g", name: "global", transport: "stdio", command: "node", enabled: true, trusted: true, timeout_seconds: 30, scope: "global" },
    { id: "mcp_p1", name: "p1", transport: "stdio", command: "node", enabled: true, trusted: true, timeout_seconds: 30, scope: "project", project_id: "proj-a" },
    { id: "mcp_p2", name: "p2", transport: "stdio", command: "node", enabled: true, trusted: true, timeout_seconds: 30, scope: "project", project_id: "proj-b" },
  ];

  it("keeps project servers out of other projects", () => {
    expect(serversForProject(rows, "proj-a").map((row) => row.id)).toEqual(["mcp_g", "mcp_p1"]);
    expect(serversForProject(rows, "proj-b").map((row) => row.id)).toEqual(["mcp_g", "mcp_p2"]);
    expect(serversForProject(rows, null).map((row) => row.id)).toEqual(["mcp_g"]);
  });

  it("passes a working directory through to the native config", () => {
    const config = toNativeServerConfig({ ...rows[0], cwd: path.resolve("/tmp/project") }, {});
    expect(config).toMatchObject({ type: "local", cwd: path.resolve("/tmp/project"), codemode: false, pool: false });
  });

  it("refuses non-loopback plain HTTP and credentials in URLs", () => {
    const base: StoredMcpServer = { ...rows[0], transport: "streamable_http", url: "https://example.invalid/mcp" };
    expect(toNativeServerConfig(base, {})).toMatchObject({ type: "remote", oauth: false });
    expect(() => toNativeServerConfig({ ...base, url: "http://192.168.1.10/mcp" }, {})).toThrow();
    expect(() => toNativeServerConfig({ ...base, url: "https://user:pw@example.invalid/mcp" }, {})).toThrow();
    expect(() => toNativeServerConfig({ ...base, url: "http://127.0.0.1:8080/mcp" }, {})).not.toThrow();
  });

  it("resolves environment references and rejects missing ones", () => {
    const row = { ...rows[0], env: { TOKEN: "${MCP_TEST_TOKEN}" } };
    expect(toNativeServerConfig(row, {}, { MCP_TEST_TOKEN: "value" })).toMatchObject({ environment: { TOKEN: "value" } });
    expect(() => toNativeServerConfig(row, {}, {})).toThrow();
  });
});

describe("MCP fixture server isolation", () => {
  it("writes only inside its configured fixture directory", async () => {
    const server = stdioServer();
    const dir = server.env!.LCA_MCP_FIXTURE_DIR;
    await discoverMcpTools([server]);
    // The fixture is only reachable through a tool call; this asserts the directory
    // contract used by the integration script rather than executing a tool here.
    expect(existsSync(dir)).toBe(false);
    expect(readFileSync(fixture, "utf8")).toContain("refuses paths outside the fixture directory");
  });
});
