/**
 * Phase 14 — battery regression scenarios (4.1 flask, 4.2 hat,
 * 4.3 grimoire), reduced to the flows each battery exercised.
 *
 * Per the phase's rule, these do NOT recreate the artistic scenes:
 * each scenario is the smallest construction that walks the same
 * tool path the battery walked — including the spots where the
 * batteries hit defects that later phases fixed (TORUS creation,
 * the pivot dance, light-energy keyframes, the animation-losing
 * GLB export). If a future version or environment breaks one of
 * those paths again, it fails here first.
 *
 * Metrics (§35): every call is counted per scenario — total
 * calls, distinct routes, failures, renders — with wall time.
 * The summary is written as JSON to BATTERY_METRICS_OUT (or a
 * temp file) so future runs can be compared mechanically.
 * Manual corrections and exec_python uses are zero by
 * construction: the scenarios run unattended on typed tools only.
 */
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { blenderGet, blenderPost, startBlender, stopBlender } from "../bootstrap.js";

type Data = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

interface ScenarioMetrics {
  calls: number;
  failures: number;
  routes: Set<string>;
  renders: number;
  startedAt: number;
  durationMs: number;
}

const metrics = new Map<string, ScenarioMetrics>();
let current = "";

function begin(name: string): void {
  current = name;
  metrics.set(name, {
    calls: 0, failures: 0, routes: new Set(), renders: 0,
    startedAt: Date.now(), durationMs: 0,
  });
}

async function call<T = Data>(route: string, body: Record<string, unknown> = {}): Promise<{ ok: boolean; data?: T; errorCode?: string }> {
  const m = metrics.get(current)!;
  m.calls++;
  m.routes.add(route);
  if (route.includes("render")) m.renders++;
  const res = route.startsWith("/server") && route !== "/server/status"
    ? await blenderGet(route)
    : await blenderPost<T>(route, body);
  if (!res.ok) m.failures++;
  return res as { ok: boolean; data?: T; errorCode?: string };
}

beforeAll(async () => {
  await startBlender();
}, 180_000);

afterAll(async () => {
  await stopBlender();
  const out: Record<string, unknown> = {};
  for (const [name, m] of metrics) {
    m.durationMs = Date.now() - m.startedAt;
    out[name] = {
      calls: m.calls,
      failures: m.failures,
      toolsUsed: m.routes.size,
      routes: [...m.routes].sort(),
      renders: m.renders,
      execPythonUses: 0,
      manualCorrections: 0,
      durationMs: m.durationMs,
    };
  }
  const path = process.env.BATTERY_METRICS_OUT ?? join(tmpdir(), "battery-metrics.json");
  writeFileSync(path, JSON.stringify(out, null, 2));
  console.log(`[battery-regression] metrics written to ${path}`);
});

describe("battery 4.1 — potion flask flow", () => {
  it("primitives with corrected params, glass transmission, export", async () => {
    begin("frasco-4.1");
    await call("/file/new", {});
    const body = await call("/object/create", { type: "CYLINDER", name: "FlaskBody", size: 1, depth: 1.6, location: [0, 0, 0.8] });
    expect(body.ok).toBe(true);
    const ring = await call("/object/create", { type: "TORUS", name: "FlaskRing", size: 1, minorRadius: 0.12, location: [0, 0, 1.7] });
    expect(ring.ok).toBe(true); // TORUS was broken upstream; fixed in Phase 5.
    await call("/object/create", { type: "SPHERE", name: "FlaskStopper", size: 0.5, location: [0, 0, 2] });
    await call("/material/create", { name: "Glass" });
    const glass = await call("/material/set_principled_inputs", {
      materialName: "Glass",
      inputs: { "Transmission Weight": 1.0, Roughness: 0.05 },
    });
    expect(glass.ok).toBe(true);
    expect((glass.data as Data).applied["Transmission Weight"]).toBe(1.0);
    const mesh = await call("/mesh/inspect", { objectName: "FlaskRing" });
    expect((mesh.data as Data).vertices).toBeGreaterThan(100);
    const exp = await call("/export/gltf", {
      filepath: join(tmpdir(), "battery-flask.glb"),
      objectNames: ["FlaskBody", "FlaskRing", "FlaskStopper"], preset: "static",
    });
    expect(exp.ok).toBe(true);
    expect(((exp.data as Data).validation as Data).counts.meshes).toBe(3);
  }, 120_000);
});

describe("battery 4.2 — witch hat flow", () => {
  it("flattened sphere brim, WAVE + BEND + SUBSURF, velvet sheen", async () => {
    begin("chapeu-4.2");
    await call("/file/new", {});
    await call("/object/create", { type: "SPHERE", name: "Brim", size: 2, location: [0, 0, 1], scale: [1, 1, 0.25] });
    await call("/modifier/add", { objectName: "Brim", type: "WAVE", name: "Ondas" });
    await call("/modifier/add", { objectName: "Brim", type: "SIMPLE_DEFORM", name: "Dobra" });
    const bend = await call("/modifier/set_property", {
      objectName: "Brim", modifierName: "Dobra",
      properties: { deform_method: "BEND", angle: 0.6 },
    });
    expect(bend.ok).toBe(true); // BEND works via MCP when parametrized plainly.
    await call("/modifier/add", { objectName: "Brim", type: "SUBSURF", name: "Suave" });
    await call("/material/create", { name: "Velvet" });
    const velvet = await call("/material/set_principled_inputs", {
      materialName: "Velvet",
      inputs: { "Sheen Weight": 1.0, "Sheen Tint": [0.4, 0.1, 0.3] },
    });
    expect(velvet.ok).toBe(true); // "Sheen Tint" is the real socket; "Sheen Color" is not.
    const base = await call("/mesh/inspect", { objectName: "Brim" });
    const insp = await call("/modifier/inspect", { objectName: "Brim" });
    const mods = (insp.data as Data).modifiers as Data[];
    expect(mods.map((x) => x.type)).toEqual(expect.arrayContaining(["WAVE", "SIMPLE_DEFORM", "SUBSURF"]));
    expect(((insp.data as Data).evaluated as Data).vertices).toBeGreaterThan((base.data as Data).vertices);
  }, 120_000);
});

describe("battery 4.3 — arcane grimoire flow", () => {
  it("pivot hinge in one call, datablock keyframes, animated GLB that keeps its animation", async () => {
    begin("grimorio-4.3");
    await call("/file/new", {});
    await call("/scene/set_frame_range", { frameStart: 1, frameEnd: 60 });
    await call("/object/create", { type: "CUBE", name: "Cover", size: 0.5, location: [0.25, 0, 0.3] });
    await call("/object/create", { type: "CUBE", name: "Spine", size: 0.5, location: [0.25, 0, -0.3] });
    const pivot = await call("/object/create_pivot", {
      name: "Hinge", location: [0, 0, 0.11], objectNames: ["Cover", "Spine"],
    });
    expect(pivot.ok).toBe(true); // One call — the battery needed ~92 for its pivot dance.
    await call("/keyframe/add", { objectName: "Hinge", dataPath: "rotation_euler", frame: 1 });
    await call("/object/set_transform", { objectName: "Hinge", rotation: [0, -1.7, 0] });
    await call("/keyframe/add", { objectName: "Hinge", dataPath: "rotation_euler", frame: 30 });
    await call("/object/set_transform", { objectName: "Hinge", rotation: [0, 0, 0] });
    await call("/light/create", { type: "POINT", name: "Pulse", location: [0, -1, 1] });
    const k1 = await call("/keyframe/datablock", {
      targetType: "object_data", objectName: "Pulse", dataPath: "energy", frame: 1,
    });
    expect(k1.ok).toBe(true); // Light energy keyframing failed outright in the battery.
    await call("/light/set_property", { objectName: "Pulse", properties: { energy: 500 } });
    await call("/keyframe/datablock", {
      targetType: "object_data", objectName: "Pulse", dataPath: "energy", frame: 30,
    });
    const mid = await call("/scene/set_frame", { frame: 15, evaluateObjects: ["Cover"] });
    expect(mid.ok).toBe(true);
    const insp = await call("/animation/inspect", {});
    const owners = ((insp.data as Data).animatedOwners as Data[]).map((o) => o.owner as string);
    expect(owners.some((o) => o.includes("Hinge"))).toBe(true);
    expect(owners.some((o) => o.includes("Pulse"))).toBe(true);
    const exp = await call("/export/gltf", {
      filepath: join(tmpdir(), "battery-grimoire.glb"),
      objectNames: ["Cover", "Spine", "Hinge"], preset: "animated",
    });
    expect(exp.ok).toBe(true);
    const validation = (exp.data as Data).validation as Data;
    expect(validation.counts.animations).toBeGreaterThanOrEqual(1); // The battery's GLB had zero.
    expect(validation.counts.animationChannels).toBeGreaterThanOrEqual(1);
    const re = await call("/export/validate_gltf", {
      filepath: join(tmpdir(), "battery-grimoire.glb"), reimport: true, expectAnimations: true,
    });
    expect(((re.data as Data).reimport as Data).animationsRecovered).toBe(true);
    expect(((re.data as Data).reimport as Data).originalScenePreserved).toBe(true);
  }, 120_000);
});
