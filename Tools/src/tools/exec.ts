/**
 * Raw Python exec — HYBRID PROFILE ONLY (Phase 13), and even then
 * disabled unless BLENDER_AGENT_ALLOW_EXEC_PYTHON=1 (ADR-008).
 * Deliberate double opt-in: the operator selects the hybrid tool
 * profile AND sets the addon's environment flag.
 */

import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

import { passthroughPost, registerTools } from "../tool-helpers.js";

export function registerExecTools(server: McpServer): void {
  registerTools(server, [
    {
      name: "exec_python",
      description:
        "HYBRID MODE ONLY — execute an arbitrary Python snippet inside Blender. This is NOT a typed tool and is not equivalent to one: no input validation, no undo discipline, no path guard, no structured contract on what the code does. Exposed only in the hybrid profile, and inert until the addon is ALSO started with BLENDER_AGENT_ALLOW_EXEC_PYTHON=1 (deliberate double opt-in). Prefer the typed tools; use this only when no typed tool can do the job, and expect the execution to be audit-logged (code hash + size).",
      inputSchema: {
        code: z.string().min(1).describe("Python source. Set `_result = ...` to return data."),
      },
      handler: passthroughPost("/exec/python"),
    },
    {
      name: "exec_status",
      description: "Hybrid mode: return whether exec_python is currently enabled in the addon and the running Python version.",
      inputSchema: {},
      handler: passthroughPost("/exec/status"),
    },
  ]);
}
