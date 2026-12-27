/**
 * Phase 13 — hybrid mode separation, at the profile level.
 *
 * The raw Python tools (exec_python/exec_status) are exposed ONLY
 * in the hybrid profile: the essential typed set plus the escape
 * hatch, nothing else. Complete and administrator — which used to
 * carry them as admin-only tools — no longer expose them at all.
 * Spawns the built server per profile and reads tools/list.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, describe, expect, it } from "vitest";

const TOOLS_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

type Msg = { id?: number; result?: { tools?: { name: string }[] } };

class ListClient {
  private proc: ChildProcess;
  private buffer = "";
  private pending = new Map<number, (m: Msg) => void>();
  private nextId = 1;

  constructor(profile: string) {
    this.proc = spawn("node", [resolve(TOOLS_DIR, "dist", "index.js")], {
      cwd: TOOLS_DIR,
      env: { ...process.env, BLENDER_AGENT_TOOL_PROFILE: profile },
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
          const msg = JSON.parse(line) as Msg;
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

  private request(method: string, params: unknown): Promise<Msg> {
    const id = this.nextId++;
    const promise = new Promise<Msg>((res) => this.pending.set(id, res));
    this.proc.stdin?.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    return promise;
  }

  async toolNames(): Promise<string[]> {
    await this.request("initialize", {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "vitest-phase13", version: "0" },
    });
    this.proc.stdin?.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
    const res = await this.request("tools/list", {});
    return (res.result?.tools ?? []).map((t) => t.name);
  }

  close(): void {
    try {
      this.proc.kill();
    } catch {
      // already gone
    }
  }
}

const clients: ListClient[] = [];
async function namesFor(profile: string): Promise<string[]> {
  const client = new ListClient(profile);
  clients.push(client);
  return client.toolNames();
}

afterAll(() => {
  for (const c of clients) c.close();
});

describe("hybrid profile separation (Phase 13)", () => {
  it("hybrid exposes the exec tools plus the essential set — and little else", async () => {
    const names = await namesFor("hybrid");
    expect(names).toContain("exec_python");
    expect(names).toContain("exec_status");
    expect(names).toContain("server_status");
    expect(names).toContain("object_create");
    expect(names).toContain("export_gltf");
    // Not the full surface, and no other admin tools:
    expect(names).not.toContain("shader_node_inspect");
    expect(names).not.toContain("blender_quit");
    expect(names).not.toContain("batch");
    expect(names.length).toBeLessThan(60);
  }, 60_000);

  it("complete no longer exposes the exec tools", async () => {
    const names = await namesFor("complete");
    expect(names).not.toContain("exec_python");
    expect(names).not.toContain("exec_status");
    expect(names).toContain("shader_node_inspect");
    expect(names.length).toBeGreaterThan(200);
  }, 60_000);

  it("administrator keeps admin tools but not the exec tools", async () => {
    const names = await namesFor("administrator");
    expect(names).not.toContain("exec_python");
    expect(names).not.toContain("exec_status");
    expect(names).toContain("blender_quit");
  }, 60_000);
});
