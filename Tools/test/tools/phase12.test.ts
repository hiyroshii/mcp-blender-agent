/**
 * Phase 12 — glTF export audit, presets, structural validation,
 * reimport comparison.
 *
 * The motivating defect is battery 4.3's: an animated scene whose
 * GLB contained zero animations, because the export handler
 * defaulted exportAnimations to False and nothing validated the
 * result. These tests pin: the new default exports animations,
 * presets produce the structure their class promises, the
 * validator reports what is really in the file (including
 * expectation mismatches), and a reimport comparison recovers the
 * animations while leaving the working scene untouched.
 */
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { blenderPost, startBlender, stopBlender } from "../bootstrap.js";

type Data = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

let workDir = "";

async function keyRotation(name: string): Promise<void> {
  await blenderPost("/keyframe/add", { objectName: name, dataPath: "rotation_euler", frame: 1 });
  await blenderPost("/object/set_transform", { objectName: name, rotation: [0, -1.2, 0] });
  await blenderPost("/keyframe/add", { objectName: name, dataPath: "rotation_euler", frame: 30 });
  await blenderPost("/object/set_transform", { objectName: name, rotation: [0, 0, 0] });
}

beforeAll(async () => {
  await startBlender();
  workDir = mkdtempSync(join(tmpdir(), "blender-agent-phase12-"));
  await blenderPost("/file/new", {});
  await blenderPost("/scene/set_frame_range", { frameStart: 1, frameEnd: 60 });
  await blenderPost("/object/create", { type: "CUBE", name: "LidA", size: 1, location: [1, 0, 0] });
  await blenderPost("/object/create", { type: "CUBE", name: "LidB", size: 1, location: [-1, 0, 0] });
  await keyRotation("LidA");
  await keyRotation("LidB");
}, 180_000);

afterAll(async () => {
  await stopBlender();
  if (workDir && existsSync(workDir)) rmSync(workDir, { recursive: true, force: true });
});

describe("export presets and the animation default (Phase 12)", () => {
  it("exports animations by default — the 4.3 regression", async () => {
    const res = await blenderPost("/export/gltf", {
      filepath: join(workDir, "default.glb"), objectNames: ["LidA", "LidB"],
    });
    expect(res.ok).toBe(true);
    const validation = (res.data as Data).validation as Data;
    expect(validation.counts.animations).toBeGreaterThanOrEqual(1);
    expect(validation.counts.animationChannels).toBeGreaterThanOrEqual(2);
  }, 60_000);

  it("preset 'animated' bakes the scene timeline into animation channels", async () => {
    const res = await blenderPost("/export/gltf", {
      filepath: join(workDir, "animated.glb"), objectNames: ["LidA", "LidB"], preset: "animated",
    });
    expect(res.ok).toBe(true);
    const data = res.data as Data;
    expect(data.preset).toBe("animated");
    expect(data.animationMode).toBe("SCENE");
    expect((data.validation as Data).counts.animations).toBeGreaterThanOrEqual(1);
    expect((data.validation as Data).counts.animationChannels).toBeGreaterThanOrEqual(2);
    expect((data.validation as Data).valid).toBe(true);
  }, 60_000);

  it("preset 'static' exports no animations; explicit false agrees", async () => {
    const byPreset = await blenderPost("/export/gltf", {
      filepath: join(workDir, "static.glb"), objectNames: ["LidA", "LidB"], preset: "static",
    });
    expect(((byPreset.data as Data).validation as Data).counts.animations).toBe(0);
    const byFlag = await blenderPost("/export/gltf", {
      filepath: join(workDir, "flag.glb"), objectNames: ["LidA", "LidB"], exportAnimations: false,
    });
    expect(((byFlag.data as Data).validation as Data).counts.animations).toBe(0);
  }, 60_000);

  it("rejects an unknown preset and an unknown animation mode", async () => {
    const badPreset = await blenderPost("/export/gltf", {
      filepath: join(workDir, "x.glb"), objectNames: ["LidA"], preset: "bogus",
    });
    expect(badPreset.ok).toBe(false);
    expect(badPreset.errorCode).toBe("INVALID_INPUT");
    const badMode = await blenderPost("/export/gltf", {
      filepath: join(workDir, "x.glb"), objectNames: ["LidA"], exportAnimationMode: "SIDEWAYS",
    });
    expect(badMode.ok).toBe(false);
    expect(badMode.errorCode).toBe("INVALID_INPUT");
  }, 60_000);
});

describe("structural validation and reimport (Phase 12)", () => {
  it("validates the animated file and flags a false expectation", async () => {
    const res = await blenderPost("/export/validate_gltf", {
      filepath: join(workDir, "animated.glb"),
    });
    expect(res.ok).toBe(true);
    const data = res.data as Data;
    expect(data.valid).toBe(true);
    expect(data.errors).toEqual([]);
    expect(data.counts.nodes).toBeGreaterThanOrEqual(2);
    expect(data.counts.triangles).toBeGreaterThan(0);
    const flagged = await blenderPost("/export/validate_gltf", {
      filepath: join(workDir, "static.glb"), expectAnimations: true,
    });
    expect((flagged.data as Data).warnings.some((w: string) => w.includes("expected animations"))).toBe(true);
  }, 60_000);

  it("reimport recovers the animations and preserves the working scene", async () => {
    const before = await blenderPost("/object/list", {});
    const res = await blenderPost("/export/validate_gltf", {
      filepath: join(workDir, "animated.glb"), reimport: true,
    });
    expect(res.ok).toBe(true);
    const reimport = (res.data as Data).reimport as Data;
    expect(reimport.error).toBeUndefined();
    expect(reimport.objectsImported).toBeGreaterThanOrEqual(2);
    expect(reimport.animationsRecovered).toBe(true);
    expect(reimport.originalScenePreserved).toBe(true);
    const after = await blenderPost("/object/list", {});
    expect((after.data as Data[]).length ?? (after.data as Data).objects?.length)
      .toBe((before.data as Data[]).length ?? (before.data as Data).objects?.length);
  }, 60_000);

  it("preset 'rigged_character' exports a skin with joints", async () => {
    await blenderPost("/object/create", { type: "CUBE", name: "Limb", size: 1, location: [4, 0, 1], scale: [0.4, 0.4, 2] });
    await blenderPost("/mesh/subdivide", { objectName: "Limb", numberCuts: 1 });
    await blenderPost("/armature/create", { name: "Arm" });
    await blenderPost("/bone/add", { armatureObjectName: "Arm", name: "Root", head: [4, 0, 0], tail: [4, 0, 1] });
    await blenderPost("/bone/add", { armatureObjectName: "Arm", name: "Tip", head: [4, 0, 1], tail: [4, 0, 2], parentName: "Root" });
    await blenderPost("/mesh/parent_to_armature", { meshObjectName: "Limb", armatureObjectName: "Arm" });
    // parent_to_armature adds the modifier but creates no vertex
    // groups (the Phase 8 finding) — skinning needs them explicit.
    await blenderPost("/vertex_group/create", { objectName: "Limb", name: "Root" });
    await blenderPost("/vertex_group/create", { objectName: "Limb", name: "Tip" });
    const sel = await blenderPost("/mesh/select_vertices", {
      objectName: "Limb", mode: "height", minValue: -10, maxValue: 10,
    });
    const indices = (sel.data as Data).indices as number[];
    expect(indices.length).toBeGreaterThan(0);
    await blenderPost("/vertex_group/set_weights", {
      objectName: "Limb",
      entries: indices.map((vertexIndex) => ({ vertexIndex, groupName: "Root", weight: 1 })),
      mode: "REPLACE",
    });
    const res = await blenderPost("/export/gltf", {
      filepath: join(workDir, "rigged.glb"), objectNames: ["Limb", "Arm"], preset: "rigged_character",
    });
    expect(res.ok).toBe(true);
    const counts = ((res.data as Data).validation as Data).counts as Data;
    expect(counts.skins).toBeGreaterThanOrEqual(1);
    expect(counts.joints).toBeGreaterThanOrEqual(2);
  }, 60_000);
});
