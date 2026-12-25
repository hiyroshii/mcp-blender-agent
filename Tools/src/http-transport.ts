/**
 * Phase 3 — Streamable HTTP transport for the MCP server.
 *
 * DISABLED BY DEFAULT. The default transport remains stdio; HTTP is
 * enabled only when BLENDER_AGENT_MCP_TRANSPORT=http is set.
 *
 * Security posture (mirrors the Phase 1 addon policy):
 * - Binds 127.0.0.1 only (BLENDER_AGENT_MCP_HTTP_HOST; binding anything
 *   else is refused at startup — remote exposure is out of scope and
 *   must go through a separate authenticated tunnel/gateway).
 * - Mandatory bearer auth with the same internal token the bridge
 *   uses (BLENDER_AGENT_TOKEN or the token file). Fail closed: when
 *   no token can be resolved, every request gets 401.
 * - Any Origin header is rejected (403 ORIGIN_FORBIDDEN) and the Host
 *   header must be a loopback name (403 HOST_FORBIDDEN) — the
 *   DNS-rebinding defence the MCP spec requires for local servers.
 * - Request body cap (BLENDER_AGENT_MAX_BODY_BYTES, default 8 MiB).
 * - Simple fixed-window rate limit per remote address
 *   (BLENDER_AGENT_MCP_HTTP_RATE_PER_MIN, default 120; 0 disables).
 *
 * This module is for local development/testing of HTTP clients. Do
 * NOT publish this endpoint: it has no TLS, no user accounts and no
 * per-tool authorization beyond the shared token.
 */

import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { randomUUID, timingSafeEqual } from "node:crypto";

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";

import { resolveBridgeToken } from "./blender-bridge.js";

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);

function jsonError(res: ServerResponse, status: number, code: string, message: string): void {
  const body = JSON.stringify({
    jsonrpc: "2.0",
    error: { code: -32000, message: `${code}: ${message}` },
    id: null,
  });
  res.writeHead(status, { "Content-Type": "application/json" }).end(body);
}

function hostIsLoopback(hostHeader: string | undefined): boolean {
  if (!hostHeader) return false;
  const host = hostHeader.startsWith("[")
    ? hostHeader.slice(0, hostHeader.indexOf("]") + 1)
    : hostHeader.split(":")[0];
  return LOOPBACK_HOSTS.has(host.toLowerCase());
}

function tokenMatches(presented: string, expected: string): boolean {
  const a = Buffer.from(presented);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

function maxBodyBytes(): number {
  const raw = Number(process.env.BLENDER_AGENT_MAX_BODY_BYTES ?? "");
  return Number.isFinite(raw) && raw > 0 ? raw : 8 * 1024 * 1024;
}

function ratePerMinute(): number {
  const raw = Number(process.env.BLENDER_AGENT_MCP_HTTP_RATE_PER_MIN ?? "");
  return Number.isFinite(raw) && raw >= 0 ? raw : 120;
}

export async function startHttpTransport(
  buildServer: () => McpServer,
): Promise<void> {
  const host = process.env.BLENDER_AGENT_MCP_HTTP_HOST ?? "127.0.0.1";
  if (!LOOPBACK_HOSTS.has(host.toLowerCase())) {
    throw new Error(
      `BLENDER_AGENT_MCP_HTTP_HOST must be a loopback address (got "${host}"). ` +
        "Remote exposure is out of scope for this transport; use a separate authenticated tunnel.",
    );
  }
  const portRaw = Number(process.env.BLENDER_AGENT_MCP_HTTP_PORT ?? "");
  const port = Number.isFinite(portRaw) && portRaw > 0 ? portRaw : 9878;
  const cap = maxBodyBytes();
  const rateLimit = ratePerMinute();

  const transports = new Map<string, StreamableHTTPServerTransport>();
  const windows = new Map<string, { start: number; count: number }>();
  let warnedNoToken = false;

  function rateOk(remote: string): boolean {
    if (rateLimit === 0) return true;
    const now = Date.now();
    const w = windows.get(remote);
    if (!w || now - w.start >= 60_000) {
      windows.set(remote, { start: now, count: 1 });
      return true;
    }
    w.count += 1;
    return w.count <= rateLimit;
  }

  async function readBody(req: IncomingMessage): Promise<Buffer | null> {
    const chunks: Buffer[] = [];
    let total = 0;
    for await (const chunk of req) {
      const buf = chunk as Buffer;
      total += buf.length;
      if (total > cap) return null;
      chunks.push(buf);
    }
    return Buffer.concat(chunks);
  }

  const httpServer = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (url.pathname !== "/mcp") {
        jsonError(res, 404, "NOT_FOUND", "Only /mcp is served.");
        return;
      }
      if (req.headers.origin) {
        jsonError(res, 403, "ORIGIN_FORBIDDEN", "Browser origins are not accepted.");
        return;
      }
      if (!hostIsLoopback(req.headers.host)) {
        jsonError(res, 403, "HOST_FORBIDDEN", "Host must be a loopback address.");
        return;
      }
      if (!rateOk(req.socket.remoteAddress ?? "?")) {
        jsonError(res, 429, "RATE_LIMITED", "Too many requests; retry later.");
        return;
      }
      const expected = resolveBridgeToken();
      if (!expected) {
        if (!warnedNoToken) {
          warnedNoToken = true;
          console.error(
            "[blender-agent] HTTP transport: no internal token resolvable " +
              "(set BLENDER_AGENT_TOKEN or start Blender once so the token file exists). Failing closed.",
          );
        }
        jsonError(res, 401, "UNAUTHORIZED", "No internal token configured.");
        return;
      }
      const auth = req.headers.authorization ?? "";
      const presented = auth.toLowerCase().startsWith("bearer ") ? auth.slice(7).trim() : "";
      if (!presented || !tokenMatches(presented, expected)) {
        jsonError(res, 401, "UNAUTHORIZED", "Missing or invalid bearer token.");
        return;
      }

      const sessionId = req.headers["mcp-session-id"] as string | undefined;
      if (sessionId && transports.has(sessionId)) {
        let parsed: unknown;
        if (req.method === "POST") {
          const body = await readBody(req);
          if (body === null) {
            jsonError(res, 413, "PAYLOAD_TOO_LARGE", `Body exceeds ${cap} bytes.`);
            return;
          }
          try {
            parsed = body.length ? JSON.parse(body.toString("utf-8")) : undefined;
          } catch {
            jsonError(res, 400, "PARSE_ERROR", "Body is not valid JSON.");
            return;
          }
        }
        await transports.get(sessionId)!.handleRequest(req, res, parsed);
        return;
      }
      if (sessionId) {
        jsonError(res, 404, "SESSION_NOT_FOUND", "Unknown or closed session.");
        return;
      }
      if (req.method !== "POST") {
        jsonError(res, 400, "SESSION_REQUIRED", "A session id is required for this request.");
        return;
      }
      const body = await readBody(req);
      if (body === null) {
        jsonError(res, 413, "PAYLOAD_TOO_LARGE", `Body exceeds ${cap} bytes.`);
        return;
      }
      let parsed: { method?: string } | undefined;
      try {
        parsed = body.length ? (JSON.parse(body.toString("utf-8")) as { method?: string }) : undefined;
      } catch {
        jsonError(res, 400, "PARSE_ERROR", "Body is not valid JSON.");
        return;
      }
      if (parsed?.method !== "initialize") {
        jsonError(res, 400, "SESSION_REQUIRED", "First request of a session must be initialize.");
        return;
      }
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: () => randomUUID(),
        onsessioninitialized: (sid) => {
          transports.set(sid, transport);
        },
        onsessionclosed: (sid) => {
          transports.delete(sid);
        },
      });
      transport.onclose = () => {
        if (transport.sessionId) transports.delete(transport.sessionId);
      };
      const server = buildServer();
      await server.connect(transport);
      await transport.handleRequest(req, res, parsed);
    } catch (err) {
      if (!res.headersSent) {
        jsonError(res, 500, "INTERNAL_ERROR", (err as Error).message);
      } else {
        res.end();
      }
    }
  });

  await new Promise<void>((resolve) => {
    httpServer.listen(port, host, () => resolve());
  });
  console.error(
    `[blender-agent] MCP Streamable HTTP transport on http://${host}:${port}/mcp ` +
      "(loopback only, bearer token required, stdio remains the default transport).",
  );
}
