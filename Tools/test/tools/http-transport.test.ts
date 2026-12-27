/**
 * Phase 3 — Streamable HTTP transport (opt-in), security posture.
 *
 * Spawns the built MCP server with BLENDER_AGENT_MCP_TRANSPORT=http on
 * a test port and verifies: bearer auth is mandatory (401), browser
 * Origin is rejected (403), a full initialize → tools/list → tools/call
 * round-trip works with the token, and unknown sessions get 404.
 * Blender runs via the standard bootstrap; the MCP server resolves the
 * shared token from the token file the addon creates.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { startBlender, stopBlender } from "../bootstrap.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const TOOLS_DIR = resolve(__dirname, "..", "..");
const PORT = (Number(process.env.BLENDER_PORT) + 3);
const BASE = `http://127.0.0.1:${PORT}/mcp`;

let proc: ChildProcess;
let token = "";

function tokenFromFile(): string {
  const file = process.env.BLENDER_AGENT_TOKEN_FILE ?? join(homedir(), ".blender-agent", "token");
  return readFileSync(file, "utf-8").trim();
}

async function post(body: unknown, headers: Record<string, string> = {}): Promise<Response> {
  return fetch(BASE, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...headers },
    body: JSON.stringify(body),
  });
}

function parseSse(text: string): Record<string, unknown> {
  const line = text.split("\n").find((l) => l.startsWith("data:"));
  return JSON.parse(line ? line.slice(5) : text) as Record<string, unknown>;
}

beforeAll(async () => {
  await startBlender();
  token = tokenFromFile();
  expect(token.length).toBeGreaterThan(10);
  proc = spawn("node", [resolve(TOOLS_DIR, "dist", "index.js")], {
    cwd: TOOLS_DIR,
    env: {
      ...process.env,
      BLENDER_AGENT_MCP_TRANSPORT: "http",
      BLENDER_AGENT_MCP_HTTP_PORT: String(PORT),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  // Wait until the port answers (any status proves it is listening).
  const deadline = Date.now() + 30_000;
  for (;;) {
    try {
      await fetch(BASE, { method: "GET" });
      break;
    } catch {
      if (Date.now() > deadline) throw new Error("HTTP transport did not start in 30s");
      await new Promise((r) => setTimeout(r, 300));
    }
  }
}, 120_000);

afterAll(async () => {
  try {
    proc?.kill();
  } catch {
    // already gone
  }
  await stopBlender();
});

describe("Streamable HTTP transport (Phase 3)", () => {
  it("rejects requests without a bearer token (401)", async () => {
    const res = await post({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} });
    expect(res.status).toBe(401);
  });

  it("rejects browser Origin headers (403)", async () => {
    const res = await post(
      { jsonrpc: "2.0", id: 1, method: "initialize", params: {} },
      { Authorization: `Bearer ${token}`, Origin: "https://evil.example" },
    );
    expect(res.status).toBe(403);
  });

  it("runs initialize → tools/list → tools/call with the token", async () => {
    const auth = { Authorization: `Bearer ${token}` };
    const init = await post(
      {
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2024-11-05",
          capabilities: {},
          clientInfo: { name: "vitest-http", version: "0" },
        },
      },
      auth,
    );
    expect(init.status).toBe(200);
    const sessionId = init.headers.get("mcp-session-id");
    expect(sessionId).toBeTruthy();
    const sessionHeaders = { ...auth, "Mcp-Session-Id": sessionId as string };

    await post({ jsonrpc: "2.0", method: "notifications/initialized" }, sessionHeaders);

    const list = await post({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }, sessionHeaders);
    expect(list.status).toBe(200);
    const listBody = parseSse(await list.text()) as { result?: { tools?: { name: string }[] } };
    const names = (listBody.result?.tools ?? []).map((t) => t.name);
    expect(names).toContain("vision_render_preview");
    expect(names.length).toBeGreaterThan(200);

    const call = await post(
      {
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: { name: "environment_capabilities", arguments: {} },
      },
      sessionHeaders,
    );
    expect(call.status).toBe(200);
    const callBody = parseSse(await call.text()) as {
      result?: { content?: { type: string; text?: string }[] };
    };
    const text = callBody.result?.content?.[0]?.text ?? "";
    expect(text).toContain("cyclesDevices");
    expect(text).toContain("eeveeSafe");
  }, 60_000);

  it("rejects unknown session ids (404)", async () => {
    const res = await post(
      { jsonrpc: "2.0", id: 9, method: "tools/list", params: {} },
      { Authorization: `Bearer ${token}`, "Mcp-Session-Id": "00000000-0000-0000-0000-000000000000" },
    );
    expect(res.status).toBe(404);
  });
});
