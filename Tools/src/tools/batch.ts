/**
 * Phase 4 — batch operations.
 *
 * The *_many tools run the corresponding single operation over a list
 * of items in one MCP call, reusing the exact addon routes the single
 * tools use (no new addon behaviour). Semantics:
 *
 * - Partial failure: every item is attempted by default
 *   (continueOnError: true) and reported individually as
 *   { index, ok, data | errorCode, message }. With
 *   continueOnError: false the batch stops at the first failure.
 *   The top-level `ok` is true only when every item succeeded.
 * - Aggregate cap: at most BLENDER_AGENT_MAX_BATCH_ITEMS items
 *   (default 100) per call — no unbounded loops.
 * - Idempotency: material_assign_many and transform_set_many are
 *   naturally repeatable (they SET absolute state, so re-running
 *   converges). object_create_many is NOT idempotent: Blender
 *   auto-suffixes duplicate names (Cube.001), so a re-run creates
 *   new objects — its dryRun exists to preview that.
 * - dryRun (all three): validates the batch against the live scene
 *   (name collisions for creates, current vs target for transforms,
 *   existence for assigns) without mutating anything.
 */

import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

import { blenderPost } from "../blender-bridge.js";
import { registerTools } from "../tool-helpers.js";
import type { ToolResult } from "../types.js";

const Vec3 = z.tuple([z.number(), z.number(), z.number()]);

function maxBatchItems(): number {
  const raw = Number(process.env.BLENDER_AGENT_MAX_BATCH_ITEMS ?? "");
  return Number.isFinite(raw) && raw > 0 ? raw : 100;
}

type ItemResult = {
  index: number;
  ok: boolean;
  data?: unknown;
  errorCode?: string;
  message?: string;
};

async function runBatch<T>(
  items: T[],
  continueOnError: boolean,
  fn: (item: T) => Promise<{ ok: boolean; data?: unknown; errorCode?: string; message?: string }>,
): Promise<ToolResult> {
  const cap = maxBatchItems();
  if (items.length > cap) {
    return {
      ok: false,
      errorCode: "INVALID_INPUT",
      message: `Batch has ${items.length} items; the cap is ${cap} (BLENDER_AGENT_MAX_BATCH_ITEMS). Split the batch.`,
      warnings: [],
    };
  }
  const results: ItemResult[] = [];
  let failed = 0;
  for (let i = 0; i < items.length; i++) {
    const r = await fn(items[i]);
    results.push({ index: i, ok: r.ok, data: r.data, errorCode: r.errorCode, message: r.message });
    if (!r.ok) {
      failed += 1;
      if (!continueOnError) break;
    }
  }
  return {
    ok: failed === 0,
    data: { total: items.length, attempted: results.length, succeeded: results.length - failed, failed, results },
    warnings: failed > 0 ? [`${failed} of ${items.length} items failed; see data.results.`] : [],
    ...(failed > 0 ? { errorCode: "BATCH_PARTIAL_FAILURE", message: `${failed} item(s) failed.` } : {}),
  };
}

async function objectNames(): Promise<Set<string>> {
  const res = await blenderPost("/object/list", {});
  const list = ((res.data as { objects?: { name: string }[] } | undefined)?.objects ?? []).map((o) => o.name);
  return new Set(list);
}

const createItem = z.object({
  type: z.enum(["CUBE", "PLANE", "SPHERE", "CYLINDER", "CONE", "TORUS", "ICOSPHERE", "EMPTY"]),
  name: z.string().optional(),
  size: z.number().positive().optional(),
  location: Vec3.optional(),
  rotation: Vec3.optional(),
  scale: Vec3.optional(),
  collectionName: z.string().optional(),
});

const assignItem = z.object({
  objectName: z.string(),
  materialName: z.string(),
  slotIndex: z.number().int().min(0).optional(),
});

const transformItem = z.object({
  objectName: z.string(),
  location: Vec3.optional(),
  rotation: Vec3.optional(),
  scale: Vec3.optional(),
});

export function registerBatchTools(server: McpServer): void {
  registerTools(server, [
    {
      name: "object_create_many",
      description:
        "Create many primitives in one call (reuses object_create per item). Per-item results; not idempotent — duplicate names are auto-suffixed by Blender. Use dryRun to preview name collisions.",
      inputSchema: {
        items: z.array(createItem).min(1).describe("Objects to create (cap: BLENDER_AGENT_MAX_BATCH_ITEMS, default 100)."),
        continueOnError: z.boolean().optional().describe("Default true. False stops at the first failure."),
        dryRun: z.boolean().optional().describe("Validate names against the scene without creating anything."),
      },
      handler: async (args) => {
        if (args.dryRun) {
          const existing = await objectNames();
          const seen = new Set<string>();
          const results = args.items.map((item, index) => {
            const name = item.name ?? item.type;
            const collision = existing.has(name) || seen.has(name);
            seen.add(name);
            return {
              index,
              ok: true,
              data: { name, wouldCollide: collision, note: collision ? "Blender would auto-suffix the name." : "Name is free." },
            };
          });
          return { ok: true, data: { total: args.items.length, attempted: 0, succeeded: 0, failed: 0, dryRun: true, results }, warnings: [] };
        }
        return runBatch(args.items, args.continueOnError !== false, async (item) => {
          const res = await blenderPost("/object/create", item as Record<string, unknown>);
          return { ok: res.ok, data: res.data, errorCode: res.errorCode, message: res.message };
        });
      },
    },
  ]);
  registerTools(server, [
    {
      name: "material_assign_many",
      description:
        "Assign materials to many objects in one call (reuses material_assign_to_object per item). Idempotent: re-running converges to the same state.",
      inputSchema: {
        items: z.array(assignItem).min(1).describe("Assignments (cap: BLENDER_AGENT_MAX_BATCH_ITEMS, default 100)."),
        continueOnError: z.boolean().optional().describe("Default true. False stops at the first failure."),
        dryRun: z.boolean().optional().describe("Check that objects and materials exist without assigning."),
      },
      handler: async (args) => {
        if (args.dryRun) {
          const existing = await objectNames();
          const results: ItemResult[] = [];
          for (let i = 0; i < args.items.length; i++) {
            const item = args.items[i];
            if (!existing.has(item.objectName)) {
              results.push({ index: i, ok: false, errorCode: "NOT_FOUND", message: `Object not found: ${item.objectName}` });
              if (args.continueOnError === false) break;
              continue;
            }
            // There is no material list/get route in the addon, so a
            // dry run can verify the object but not the material; a
            // missing material fails at real-run time with the
            // addon's own NOT_FOUND. Reported honestly per item.
            results.push({
              index: i,
              ok: true,
              data: {
                objectName: item.objectName,
                materialName: item.materialName,
                materialCheck: "not-verified (no material read route in the addon)",
              },
            });
          }
          const failed = results.filter((r) => !r.ok).length;
          return {
            ok: failed === 0,
            data: { total: args.items.length, attempted: 0, succeeded: 0, failed, dryRun: true, results },
            warnings: [],
            ...(failed > 0 ? { errorCode: "BATCH_PARTIAL_FAILURE", message: `${failed} item(s) would fail.` } : {}),
          };
        }
        return runBatch(args.items, args.continueOnError !== false, async (item) => {
          const res = await blenderPost("/material/assign_to_object", item as Record<string, unknown>);
          return { ok: res.ok, data: res.data, errorCode: res.errorCode, message: res.message };
        });
      },
    },
  ]);
  registerTools(server, [
    {
      name: "transform_set_many",
      description:
        "Set absolute location/rotation/scale on many objects in one call (reuses object_set_transform per item). Idempotent: values are absolute, so re-running converges. dryRun reports current vs target without mutating. (Named set_many, not apply_many: it sets transforms; baking into mesh data is object_apply_transform.)",
      inputSchema: {
        items: z.array(transformItem).min(1).describe("Transforms to set (cap: BLENDER_AGENT_MAX_BATCH_ITEMS, default 100)."),
        continueOnError: z.boolean().optional().describe("Default true. False stops at the first failure."),
        dryRun: z.boolean().optional().describe("Report current vs target transforms without changing anything."),
      },
      handler: async (args) => {
        if (args.dryRun) {
          const results: ItemResult[] = [];
          for (let i = 0; i < args.items.length; i++) {
            const item = args.items[i];
            const info = await blenderPost("/object/get_info", { objectName: item.objectName });
            if (!info.ok) {
              results.push({ index: i, ok: false, errorCode: info.errorCode, message: info.message });
              if (args.continueOnError === false) break;
              continue;
            }
            results.push({
              index: i,
              ok: true,
              data: {
                objectName: item.objectName,
                current: info.data,
                target: { location: item.location, rotation: item.rotation, scale: item.scale },
              },
            });
          }
          const failed = results.filter((r) => !r.ok).length;
          return {
            ok: failed === 0,
            data: { total: args.items.length, attempted: 0, succeeded: 0, failed, dryRun: true, results },
            warnings: [],
            ...(failed > 0 ? { errorCode: "BATCH_PARTIAL_FAILURE", message: `${failed} item(s) would fail.` } : {}),
          };
        }
        return runBatch(args.items, args.continueOnError !== false, async (item) => {
          const res = await blenderPost("/object/set_transform", item as Record<string, unknown>);
          return { ok: res.ok, data: res.data, errorCode: res.errorCode, message: res.message };
        });
      },
    },
  ]);
}
