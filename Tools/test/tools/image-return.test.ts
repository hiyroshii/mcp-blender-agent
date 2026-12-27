/**
 * Phase 2 — native MCP image return, end-to-end over stdio.
 *
 * Spawns the built MCP server (dist/index.js) as a real client would,
 * speaks JSON-RPC to it, and asserts that image-producing tools return
 * native MCP image content blocks (and that returnImage:false keeps
 * the classic text-only result).
 */
import { spawn, type ChildProcess } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { startBlender, stopBlender } from "../bootstrap.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const TOOLS_DIR = resolve(__dirname, "..", "..");

type JsonRpcResponse = {
  id?: number;
  result?: {
    content?: { type: string; text?: string; data?: string; mimeType?: string }[];
    isError?: boolean;
  };
  error?: { message: string };
};

class McpStdioClient {
  private proc: ChildProcess;
  private buffer = "";
  private pending = new Map<number, (r: JsonRpcResponse) => void>();
  private nextId = 1;

  constructor() {
    this.proc = spawn("node", [resolve(TOOLS_DIR, "dist", "index.js")], {
      cwd: TOOLS_DIR,
      env: { ...process.env },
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
          const msg = JSON.parse(line) as JsonRpcResponse;
          if (msg.id !== undefined && this.pending.has(msg.id)) {
            this.pending.get(msg.id)!(msg);
            this.pending.delete(msg.id);
          }
        } catch {
          // Non-JSON line (server log) — ignore.
        }
      }
    });
  }

  async request(method: string, params: unknown): Promise<JsonRpcResponse> {
    const id = this.nextId++;
    const payload = JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n";
    const promise = new Promise<JsonRpcResponse>((res) => this.pending.set(id, res));
    this.proc.stdin?.write(payload);
    return promise;
  }

  notify(method: string): void {
    this.proc.stdin?.write(JSON.stringify({ jsonrpc: "2.0", method }) + "\n");
  }

  async callTool(name: string, args: Record<string, unknown>): Promise<JsonRpcResponse> {
    return this.request("tools/call", { name, arguments: args });
  }

  close(): void {
    try {
      this.proc.kill();
    } catch {
      // already gone
    }
  }
}

let client: McpStdioClient;

beforeAll(async () => {
  await startBlender();
  client = new McpStdioClient();
  const init = await client.request("initialize", {
    protocolVersion: "2024-11-05",
    capabilities: {},
    clientInfo: { name: "vitest-image-return", version: "0" },
  });
  expect(init.error).toBeUndefined();
  client.notify("notifications/initialized");
}, 120_000);

afterAll(async () => {
  client?.close();
  await stopBlender();
});

describe("native MCP image return (Phase 2)", () => {
  it("vision_render_preview returns an image block by default", async () => {
    const res = await client.callTool("vision_render_preview", {
      outputPath: "/tmp/mcp-img-preview.png",
      resolution: 128,
      samples: 4,
    });
    expect(res.result?.isError).not.toBe(true);
    const content = res.result?.content ?? [];
    const image = content.find((c) => c.type === "image");
    expect(image).toBeDefined();
    expect(image?.mimeType).toBe("image/png");
    const bytes = Buffer.from(image?.data ?? "", "base64");
    expect(bytes.subarray(0, 4).toString("hex")).toBe("89504e47"); // PNG magic
    // The base64 must not be duplicated inside the text payload.
    const text = content.find((c) => c.type === "text")?.text ?? "";
    expect(text).not.toContain(image?.data ?? "###");
  }, 120_000);

  it("returnImage:false keeps the text-only result", async () => {
    const res = await client.callTool("vision_render_preview", {
      outputPath: "/tmp/mcp-img-preview-text.png",
      resolution: 128,
      samples: 4,
      returnImage: false,
    });
    expect(res.result?.isError).not.toBe(true);
    const content = res.result?.content ?? [];
    expect(content.every((c) => c.type === "text")).toBe(true);
  }, 120_000);

  it("render_render_still returns an image only when asked", async () => {
    await client.callTool("render_set_engine", { engine: "CYCLES" });
    await client.callTool("render_set_resolution", { width: 128, height: 128 });
    await client.callTool("render_set_cycles_samples", { samples: 4 });
    const res = await client.callTool("render_render_still", {
      filepath: "/tmp/mcp-img-still.png",
      returnImage: true,
    });
    expect(res.result?.isError).not.toBe(true);
    const image = (res.result?.content ?? []).find((c) => c.type === "image");
    expect(image).toBeDefined();
  }, 120_000);
});
