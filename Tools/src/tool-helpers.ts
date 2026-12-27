/**
 * Helpers shared by every tool registration file.
 */

import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

import { blenderGet, blenderPost, BlenderBridgeError } from "./blender-bridge.js";
import { recordExposed, toolAllowed } from "./profiles.js";
import type { ToolResult } from "./types.js";

export type ToolHandler<TArgs> = (args: TArgs) => Promise<ToolResult>;

type McpCallContent =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: string };
type McpCallResult = {
  [x: string]: unknown;
  content: McpCallContent[];
  isError?: boolean;
};

/** Convert a ToolResult into the MCP content payload. Image payloads
 * become native MCP image blocks; they are stripped from the JSON text
 * so the base64 is never duplicated in the response. */
export function toMcpResult(result: ToolResult): McpCallResult {
  const { images, ...rest } = result;
  const content: McpCallContent[] = [
    { type: "text", text: JSON.stringify(rest, null, 2) },
  ];
  for (const img of images ?? []) {
    content.push({ type: "image", data: img.data, mimeType: img.mimeType });
  }
  return { content, isError: !result.ok };
}

/** Catch BlenderBridgeError + unknown errors and return a structured ToolResult. */
export async function safe<TArgs>(args: TArgs, fn: ToolHandler<TArgs>): Promise<ReturnType<typeof toMcpResult>> {
  try {
    const result = await fn(args);
    return toMcpResult(result);
  } catch (err) {
    if (err instanceof BlenderBridgeError) {
      return toMcpResult({
        ok: false,
        errorCode: err.errorCode,
        message: err.message,
        warnings: [],
      });
    }
    return toMcpResult({
      ok: false,
      errorCode: "INTERNAL_ERROR",
      message: (err as Error).message,
    });
  }
}

/** Compact tool definition consumed by `registerTools`. */
export interface ToolDef<Shape extends z.ZodRawShape> {
  name: string;
  description: string;
  inputSchema: Shape;
  handler: (args: z.infer<z.ZodObject<Shape>>) => Promise<ToolResult>;
}

/** Register an array of ToolDef on an McpServer, filtered by the
 * active tool profile (Phase 4; "complete" keeps every tool). */
export function registerTools<Shape extends z.ZodRawShape>(
  server: McpServer,
  tools: ToolDef<Shape>[],
): void {
  const kept = tools.filter((t) => toolAllowed(t.name));
  recordExposed(kept.map((t) => t.name));
  for (const t of kept) {
    // The SDK's tool() callback inference is too strict for our generic helper;
    // we already produce a fully-compatible CallToolResult shape from `safe()`,
    // so we cast the callback to the SDK's expected signature.
    const cb = async (args: z.infer<z.ZodObject<Shape>>): Promise<McpCallResult> =>
      safe(args, t.handler);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (server.tool as any)(t.name, t.description, t.inputSchema, cb);
  }
}

/** Convenience for "POST /<path>" forwarding tools.
 *
 * `opts.timeoutMs` overrides the bridge's default HTTP timeout — set it for
 * tools that wrap a heavy main-thread op (render, bake, remesh) so the client
 * waits long enough for the legitimate result instead of aborting early.
 */
export function passthroughPost<Shape extends z.ZodRawShape>(
  path: string,
  opts?: { timeoutMs?: number },
): (args: z.infer<z.ZodObject<Shape>>) => Promise<ToolResult> {
  return async (args) => {
    const res = await blenderPost(path, args as Record<string, unknown>, opts?.timeoutMs);
    return res;
  };
}

/** Convenience for "GET /<path>" forwarding tools. */
export function passthroughGet<Shape extends z.ZodRawShape>(
  path: string,
  opts?: { timeoutMs?: number },
): (_args: z.infer<z.ZodObject<Shape>>) => Promise<ToolResult> {
  return async () => {
    const res = await blenderGet(path, opts?.timeoutMs);
    return res;
  };
}

const IMAGE_MIME: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
};

/** Max bytes for a native image payload (env BLENDER_AGENT_MAX_IMAGE_BYTES). */
function maxImageBytes(): number {
  const raw = Number(process.env.BLENDER_AGENT_MAX_IMAGE_BYTES ?? "");
  return Number.isFinite(raw) && raw > 0 ? raw : 2_000_000;
}

/**
 * POST passthrough for image-producing tools (Phase 2 — native image
 * return). When the caller passes `returnImage` (or the tool default
 * enables it), the file the addon produced is read back by the bridge
 * and attached as a native MCP image block. The file is still saved on
 * disk exactly as before; `returnImage: false` gives the classic
 * text-only result. Oversized or unreadable files degrade to a warning,
 * never to a failed call.
 */
export function passthroughImagePost<Shape extends z.ZodRawShape>(
  path: string,
  opts?: { timeoutMs?: number; defaultReturnImage?: boolean },
): (args: z.infer<z.ZodObject<Shape>>) => Promise<ToolResult> {
  return async (args) => {
    const { returnImage, ...forward } = args as Record<string, unknown>;
    const res = await blenderPost(path, forward, opts?.timeoutMs);
    const want = typeof returnImage === "boolean" ? returnImage : opts?.defaultReturnImage === true;
    if (!want || !res.ok) return res;
    const data = (res.data ?? {}) as Record<string, unknown>;
    const filepath = typeof data.filepath === "string" ? data.filepath
      : typeof data.outputPath === "string" ? data.outputPath : null;
    if (!filepath) return res;
    const ext = filepath.slice(filepath.lastIndexOf(".")).toLowerCase();
    const mimeType = IMAGE_MIME[ext];
    if (!mimeType) return res;
    try {
      const { readFile, stat } = await import("node:fs/promises");
      const st = await stat(filepath);
      if (st.size > maxImageBytes()) {
        return {
          ...res,
          warnings: [
            ...(res.warnings ?? []),
            `Native image omitted: ${filepath} is ${st.size} bytes, over the ${maxImageBytes()} byte cap (BLENDER_AGENT_MAX_IMAGE_BYTES). Render smaller or raise the cap.`,
          ],
        };
      }
      const buf = await readFile(filepath);
      return { ...res, images: [{ data: buf.toString("base64"), mimeType }] };
    } catch (err) {
      return {
        ...res,
        warnings: [
          ...(res.warnings ?? []),
          `Native image omitted: could not read ${filepath} (${(err as Error).message}).`,
        ],
      };
    }
  };
}
