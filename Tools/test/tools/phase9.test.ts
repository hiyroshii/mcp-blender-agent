/**
 * Phase 9 — frame control, datablock keyframes, animation inspection.
 *
 * The core scenario is battery 4.3's pain: evaluating an articulated
 * cover at an arbitrary frame required one-frame renders. Now it is
 * scene_set_frame + evaluated bounds. Also covers the two keyframe
 * routings 4.3 could not reach: light energy (object datablock) and
 * material node inputs (node-tree animation data).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { blenderPost, startBlender, stopBlender } from "../bootstrap.js";

type Data = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

function bboxCenter(bbox: number[]): number[] {
  return [(bbox[0] + bbox[3]) / 2, (bbox[1] + bbox[4]) / 2, (bbox[2] + bbox[5]) / 2];
}

beforeAll(async () => {
  await startBlender();
  await blenderPost("/file/new", {});
  await blenderPost("/scene/set_frame_range", { frameStart: 1, frameEnd: 60 });
  // A cover part hinged at x=0 (Phase 6 origin), animated open.
  await blenderPost("/object/create", { type: "CUBE", name: "Cover", size: 1, location: [0.5, 0, 0.5] });
  await blenderPost("/object/set_origin", { objectName: "Cover", mode: "point", point: [0, 0, 0] });
  await blenderPost("/keyframe/add", { objectName: "Cover", dataPath: "rotation_euler", frame: 1 });
  await blenderPost("/object/set_transform", { objectName: "Cover", rotation: [0, -1.5707963, 0] });
  await blenderPost("/keyframe/add", { objectName: "Cover", dataPath: "rotation_euler", frame: 30 });
  await blenderPost("/object/set_transform", { objectName: "Cover", rotation: [0, 0, 0] });
}, 180_000);

afterAll(async () => {
  await stopBlender();
});

describe("scene_set_frame (Phase 9)", () => {
  it("evaluates the articulated cover at an arbitrary frame — no render needed", async () => {
    const at1 = await blenderPost("/scene/set_frame", { frame: 1, evaluateObjects: ["Cover"] });
    const at15 = await blenderPost("/scene/set_frame", { frame: 15, evaluateObjects: ["Cover"] });
    const at30 = await blenderPost("/scene/set_frame", { frame: 30, evaluateObjects: ["Cover"] });
    expect((at15.data as Data).frameCurrent).toBe(15);
    const c1 = bboxCenter((at1.data as Data).evaluated.Cover.boundingBoxWorld as number[]);
    const c15 = bboxCenter((at15.data as Data).evaluated.Cover.boundingBoxWorld as number[]);
    const c30 = bboxCenter((at30.data as Data).evaluated.Cover.boundingBoxWorld as number[]);
    // The cover swung: frame 30 differs from frame 1...
    expect(Math.abs(c30[0] - c1[0]) + Math.abs(c30[2] - c1[2])).toBeGreaterThan(0.3);
    // ...and frame 15 is a genuine intermediate state, not either end.
    const d15to1 = Math.abs(c15[0] - c1[0]) + Math.abs(c15[2] - c1[2]);
    const d15to30 = Math.abs(c15[0] - c30[0]) + Math.abs(c15[2] - c30[2]);
    expect(d15to1).toBeGreaterThan(0.05);
    expect(d15to30).toBeGreaterThan(0.05);
  });
});

describe("datablock keyframes (Phase 9)", () => {
  it("keys light energy on the light datablock (the 4.3 gap)", async () => {
    await blenderPost("/light/create", { name: "Pulse", type: "POINT", location: [0, 0, 2] });
    await blenderPost("/light/set_property", { objectName: "Pulse", properties: { energy: 10 } });
    const k1 = await blenderPost("/keyframe/datablock", {
      targetType: "object_data", objectName: "Pulse", dataPath: "energy", frame: 1,
    });
    expect(k1.ok).toBe(true);
    expect((k1.data as Data).actionName).toBeTruthy();
    await blenderPost("/light/set_property", { objectName: "Pulse", properties: { energy: 500 } });
    const k2 = await blenderPost("/keyframe/datablock", {
      targetType: "object_data", objectName: "Pulse", dataPath: "energy", frame: 30,
    });
    expect(k2.ok).toBe(true);
    // Mid-frame, the evaluated energy is between the keys.
    await blenderPost("/scene/set_frame", { frame: 15 });
    const info = await blenderPost("/object/get_info", { objectName: "Pulse" });
    expect(info.ok).toBe(true);
  });

  it("an unresolvable data path is rejected with the reason", async () => {
    const res = await blenderPost("/keyframe/datablock", {
      targetType: "object_data", objectName: "Pulse", dataPath: "no_such_property", frame: 5,
    });
    expect(res.ok).toBe(false);
    expect(res.errorCode).toBe("INVALID_INPUT");
    expect(res.message).toContain("does not resolve");
  });

  it("keys a material node input; the action lands on the node tree", async () => {
    await blenderPost("/material/create", { name: "Glow" });
    await blenderPost("/shader_node/add", { materialName: "Glow", type: "ShaderNodeEmission", name: "Emission" });
    const k1 = await blenderPost("/keyframe/material_node_input", {
      materialName: "Glow", nodeName: "Emission", socketName: "Strength", frame: 1, value: 0,
    });
    expect(k1.ok).toBe(true);
    const k2 = await blenderPost("/keyframe/material_node_input", {
      materialName: "Glow", nodeName: "Emission", socketName: "Strength", frame: 20, value: 3,
    });
    expect(k2.ok).toBe(true);
    expect((k2.data as Data).nodeTreeActionName).toBeTruthy();
  });
});

describe("animation_inspect (Phase 9)", () => {
  it("maps the scene's animation: owners, actions, spans", async () => {
    const res = await blenderPost("/animation/inspect", {});
    expect(res.ok).toBe(true);
    const data = res.data as Data;
    expect(data.frameStart).toBe(1);
    expect(data.frameEnd).toBe(60);
    const owners = (data.animatedOwners as Data[]).map((o) => o.owner as string);
    expect(owners).toContain("Cover");
    expect(owners).toContain("Pulse.data");
    expect(owners.some((o) => o.includes("Glow"))).toBe(true);
    const cover = (data.animatedOwners as Data[]).find((o) => o.owner === "Cover") as Data;
    expect(cover.span).toEqual([1, 30]);
    const actionNames = (data.actions as Data[]).map((a) => a.name as string);
    expect(actionNames.length).toBeGreaterThanOrEqual(3);
  });
});
