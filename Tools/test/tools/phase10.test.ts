/**
 * Phase 10 — Blender 5.x compatibility: animation inspection on
 * both action systems.
 *
 * Blender 4.4+ replaced the flat action model with layered actions
 * (fcurves live in channel bags under layers -> strips ->
 * channelbags, addressed per owner slot); Blender 4.2 exposes
 * action.fcurves directly. /animation/inspect must return the same
 * contract — exact fcurve counts and keyframe spans per owner and
 * per action — on both. This file runs unchanged against either
 * Blender; the suite is executed on 4.2.9 and on 5.3.1.
 *
 * The counts asserted here are the regression teeth: on the broken
 * 5.x route the call errors outright, and a traversal that read the
 * wrong container would report 0s instead of the real counts.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { blenderPost, startBlender, stopBlender } from "../bootstrap.js";

type Data = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

beforeAll(async () => {
  await startBlender();
  await blenderPost("/file/new", {});
  await blenderPost("/scene/set_frame_range", { frameStart: 1, frameEnd: 60 });
  // One object, two keyed property groups: location (3 fcurves) and
  // rotation_euler (3 fcurves) in a single action, span [1, 30].
  await blenderPost("/object/create", { type: "CUBE", name: "Box", size: 1, location: [0, 0, 0] });
  await blenderPost("/keyframe/add", { objectName: "Box", dataPath: "location", frame: 1 });
  await blenderPost("/keyframe/add", { objectName: "Box", dataPath: "rotation_euler", frame: 1 });
  await blenderPost("/object/set_transform", {
    objectName: "Box", location: [1, 0, 0], rotation: [0, 0, 0.5],
  });
  await blenderPost("/keyframe/add", { objectName: "Box", dataPath: "location", frame: 30 });
  await blenderPost("/keyframe/add", { objectName: "Box", dataPath: "rotation_euler", frame: 30 });
  // A light datablock: energy keyed at 1 and 20 (1 fcurve).
  await blenderPost("/light/create", { name: "Pulse", type: "POINT", location: [0, 0, 2] });
  await blenderPost("/light/set_property", { objectName: "Pulse", properties: { energy: 10 } });
  await blenderPost("/keyframe/datablock", {
    targetType: "object_data", objectName: "Pulse", dataPath: "energy", frame: 1,
  });
  await blenderPost("/light/set_property", { objectName: "Pulse", properties: { energy: 500 } });
  await blenderPost("/keyframe/datablock", {
    targetType: "object_data", objectName: "Pulse", dataPath: "energy", frame: 20,
  });
  // A material node tree: Emission Strength keyed at 1 and 40 (1 fcurve).
  await blenderPost("/material/create", { name: "Glow" });
  await blenderPost("/shader_node/add", { materialName: "Glow", type: "ShaderNodeEmission", name: "Emission" });
  await blenderPost("/keyframe/material_node_input", {
    materialName: "Glow", nodeName: "Emission", socketName: "Strength", frame: 1, value: 0,
  });
  await blenderPost("/keyframe/material_node_input", {
    materialName: "Glow", nodeName: "Emission", socketName: "Strength", frame: 40, value: 3,
  });
}, 180_000);

afterAll(async () => {
  await stopBlender();
});

describe("animation_inspect on both action systems (Phase 10)", () => {
  it("reports exact per-owner fcurve counts and spans", async () => {
    const res = await blenderPost("/animation/inspect", {});
    expect(res.ok).toBe(true);
    const owners = (res.data as Data).animatedOwners as Data[];
    const box = owners.find((o) => o.owner === "Box") as Data;
    expect(box).toBeTruthy();
    expect(box.fcurves).toBe(6);
    expect(box.span).toEqual([1, 30]);
    const pulse = owners.find((o) => o.owner === "Pulse.data") as Data;
    expect(pulse).toBeTruthy();
    expect(pulse.fcurves).toBe(1);
    expect(pulse.span).toEqual([1, 20]);
    const glow = owners.find((o) => (o.owner as string).includes("Glow")) as Data;
    expect(glow).toBeTruthy();
    expect(glow.fcurves).toBe(1);
    expect(glow.span).toEqual([1, 40]);
  });

  it("keeps the per-action listing consistent with the owners", async () => {
    const res = await blenderPost("/animation/inspect", {});
    expect(res.ok).toBe(true);
    const data = res.data as Data;
    const owners = data.animatedOwners as Data[];
    const actions = data.actions as Data[];
    expect(actions.length).toBe(3);
    // Every owner's action appears in the file-level listing with
    // the same count and span the owner reported.
    for (const owner of owners) {
      const action = actions.find((a) => a.name === owner.actionName) as Data;
      expect(action).toBeTruthy();
      expect(action.fcurves).toBe(owner.fcurves);
      expect(action.span).toEqual(owner.span);
    }
    const total = actions.reduce((sum, a) => sum + (a.fcurves as number), 0);
    expect(total).toBe(8);
  });
});
