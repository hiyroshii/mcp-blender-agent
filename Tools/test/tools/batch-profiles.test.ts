/**
 * Phase 4 — batch operations and tool profiles.
 *
 * Batch tools are exercised through a real stdio MCP client against a
 * live Blender; effects are verified through the bridge. Profiles are
 * verified by spawning servers with BLENDER_AGENT_TOOL_PROFILE set
 * and listing their tools over the HTTP transport.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { dirname, resolve, join } from "node:path";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { blenderPost, startBlender, stopBlender } from "../bootstrap.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const TOOLS_DIR = resolve(__dirname, "..", "..");

type CallResult = {
  result?: { content?: { type: string; text?: string }[]; isError?: boolean };
  error?: { message: string };
};

class McpStdioClient {
  private proc: ChildProcess;
  private buffer = "";
  private pending = new Map<number, (r: CallResult & { id?: number }) => void>();
  private nextId = 1;

  constructor(env: Record<string, string> = {}) {
    this.proc = spawn("node", [resolve(TOOLS_DIR, "dist", "index.js")], {
      cwd: TOOLS_DIR,
      env: { ...process.env, ...env },
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.proc.stdout?.on("data", (chunk: Buffer) => {
      this.buffer += chunk.toString("utf-8");
      let idx: number;
      while ((idx = this.buffer.indexOf("\n")) >= 0) {
        const line = this.buffer.slice(0, idx).trim();
        this.buffer = this.buffer.slice(idx + 1);
        if (!line) continue;
        try {
          const msg = JSON.parse(line) as CallResult & { id?: number };
          if (msg.id !== undefined && this.pending.has(msg.id)) {
            this.pending.get(msg.id)!(msg);
            this.pending.delete(msg.id);
          }
        } catch {
          // ignore non-JSON lines
        }
      }
    });
  }

  async request(method: string, params: unknown): Promise<CallResult> {
    const id = this.nextId++;
    const promise = new Promise<CallResult>((res) => this.pending.set(id, res));
    this.proc.stdin?.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    return promise;
  }

  notify(method: string): void {
    this.proc.stdin?.write(JSON.stringify({ jsonrpc: "2.0", method }) + "\n");
  }

  async callTool(name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
    const res = await this.request("tools/call", { name, arguments: args });
    const text = res.result?.content?.[0]?.text ?? "{}";
    return JSON.parse(text) as Record<string, unknown>;
  }

  close(): void {
    try {
      this.proc.kill();
    } catch {
      // already gone
    }
  }
}

async function initClient(client: McpStdioClient): Promise<void> {
  await client.request("initialize", {
    protocolVersion: "2024-11-05",
    capabilities: {},
    clientInfo: { name: "vitest-batch", version: "0" },
  });
  client.notify("notifications/initialized");
}

async function httpToolNames(port: number, profile: string): Promise<string[]> {
  const token = readFileSync(process.env.BLENDER_AGENT_TOKEN_FILE ?? join(homedir(), ".blender-agent", "token"), "utf-8").trim();
  const proc = spawn("node", [resolve(TOOLS_DIR, "dist", "index.js")], {
    cwd: TOOLS_DIR,
    env: {
      ...process.env,
      BLENDER_AGENT_MCP_TRANSPORT: "http",
      BLENDER_AGENT_MCP_HTTP_PORT: String(port),
      BLENDER_AGENT_TOOL_PROFILE: profile,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  try {
    const base = `http://127.0.0.1:${port}/mcp`;
    const headers = {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      Authorization: `Bearer ${token}`,
    };
    const deadline = Date.now() + 30_000;
    for (;;) {
      try {
        await fetch(base, { method: "GET" });
        break;
      } catch {
        if (Date.now() > deadline) throw new Error("server did not start");
        await new Promise((r) => setTimeout(r, 300));
      }
    }
    const init = await fetch(base, {
      method: "POST",
      headers,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "t", version: "0" } },
      }),
    });
    const sid = init.headers.get("mcp-session-id") as string;
    const list = await fetch(base, {
      method: "POST",
      headers: { ...headers, "Mcp-Session-Id": sid },
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }),
    });
    const text = await list.text();
    const line = text.split("\n").find((l) => l.startsWith("data:"));
    const body = JSON.parse(line ? line.slice(5) : text) as { result?: { tools?: { name: string }[] } };
    return (body.result?.tools ?? []).map((t) => t.name);
  } finally {
    proc.kill();
  }
}

let client: McpStdioClient;

beforeAll(async () => {
  await startBlender();
  await blenderPost("/file/new", {});
  client = new McpStdioClient();
  await initClient(client);
}, 120_000);

afterAll(async () => {
  client?.close();
  await stopBlender();
});

describe("batch operations (Phase 4)", () => {
  it("object_create_many creates all items and reports per-item results", async () => {
    const res = await client.callTool("object_create_many", {
      items: [
        { type: "CUBE", name: "BatchA", location: [0, 0, 0] },
        { type: "SPHERE", name: "BatchB", location: [3, 0, 0] },
        { type: "CYLINDER", name: "BatchC", location: [6, 0, 0] },
      ],
    });
    expect(res.ok).toBe(true);
    const data = res.data as { succeeded: number; failed: number };
    expect(data.succeeded).toBe(3);
    expect(data.failed).toBe(0);
    const list = await blenderPost("/object/list", {});
    const names = ((list.data as { objects: { name: string }[] }).objects ?? []).map((o) => o.name);
    expect(names).toEqual(expect.arrayContaining(["BatchA", "BatchB", "BatchC"]));
  }, 60_000);

  it("object_create_many dryRun flags collisions and creates nothing", async () => {
    const before = await blenderPost("/object/list", {});
    const res = await client.callTool("object_create_many", {
      items: [{ type: "CUBE", name: "BatchA" }, { type: "CUBE", name: "BatchNew" }],
      dryRun: true,
    });
    expect(res.ok).toBe(true);
    const data = res.data as { dryRun: boolean; results: { data?: { wouldCollide?: boolean } }[] };
    expect(data.dryRun).toBe(true);
    expect(data.results[0].data?.wouldCollide).toBe(true);
    expect(data.results[1].data?.wouldCollide).toBe(false);
    const after = await blenderPost("/object/list", {});
    expect((after.data as { count: number }).count).toBe((before.data as { count: number }).count);
  }, 60_000);

  it("material_assign_many reports partial failure per item", async () => {
    await blenderPost("/material/create", { name: "BatchMat" });
    const res = await client.callTool("material_assign_many", {
      items: [
        { objectName: "BatchA", materialName: "BatchMat" },
        { objectName: "BatchB", materialName: "MaterialQueNaoExiste" },
        { objectName: "BatchC", materialName: "BatchMat" },
      ],
    });
    expect(res.ok).toBe(false);
    expect(res.errorCode).toBe("BATCH_PARTIAL_FAILURE");
    const data = res.data as { succeeded: number; failed: number; results: { ok: boolean }[] };
    expect(data.succeeded).toBe(2);
    expect(data.failed).toBe(1);
    expect(data.results.map((r) => r.ok)).toEqual([true, false, true]);
  }, 60_000);

  it("transform_set_many sets absolute transforms; dryRun does not mutate", async () => {
    const dry = await client.callTool("transform_set_many", {
      items: [{ objectName: "BatchA", location: [9, 9, 9] }],
      dryRun: true,
    });
    expect(dry.ok).toBe(true);
    let info = await blenderPost("/object/get_info", { objectName: "BatchA" });
    expect((info.data as { location: number[] }).location).not.toEqual([9, 9, 9]);

    const res = await client.callTool("transform_set_many", {
      items: [{ objectName: "BatchA", location: [5, 0, 0] }],
    });
    expect(res.ok).toBe(true);
    info = await blenderPost("/object/get_info", { objectName: "BatchA" });
    expect((info.data as { location: number[] }).location).toEqual([5, 0, 0]);
    // Idempotent: running again converges to the same state.
    const again = await client.callTool("transform_set_many", {
      items: [{ objectName: "BatchA", location: [5, 0, 0] }],
    });
    expect(again.ok).toBe(true);
    info = await blenderPost("/object/get_info", { objectName: "BatchA" });
    expect((info.data as { location: number[] }).location).toEqual([5, 0, 0]);
  }, 60_000);
});

describe("tool profiles (Phase 4)", () => {
  it("essential exposes a small set without admin or rigging tools", async () => {
    const names = await httpToolNames((Number(process.env.BLENDER_PORT) + 4), "essential");
    expect(names.length).toBeLessThanOrEqual(40);
    expect(names).toContain("vision_render_preview");
    expect(names).toContain("object_create_many");
    expect(names).not.toContain("armature_create");
    expect(names).not.toContain("exec_python");
    expect(names).not.toContain("batch");
  }, 60_000);

  it("modeling exposes batch + mesh tools but not render or admin tools", async () => {
    const names = await httpToolNames((Number(process.env.BLENDER_PORT) + 5), "modeling");
    expect(names).toContain("object_create_many");
    expect(names).toContain("mesh_bevel");
    expect(names).toContain("object_create");
    expect(names).not.toContain("render_render_still");
    expect(names).not.toContain("exec_python");
    expect(names).not.toContain("armature_create");
  }, 60_000);

  it("an unknown profile aborts startup with the valid list", async () => {
    const proc = spawn("node", [resolve(TOOLS_DIR, "dist", "index.js")], {
      cwd: TOOLS_DIR,
      env: { ...process.env, BLENDER_AGENT_TOOL_PROFILE: "bogus" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const stderr = await new Promise<string>((res) => {
      let buf = "";
      proc.stderr?.on("data", (c: Buffer) => {
        buf += c.toString();
      });
      proc.on("exit", () => res(buf));
      setTimeout(() => {
        proc.kill();
        res(buf);
      }, 10_000);
    });
    expect(stderr).toContain("Unknown BLENDER_AGENT_TOOL_PROFILE");
  }, 30_000);
});
