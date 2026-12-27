/**
 * Phase 8 — weight inspection/editing and deformation validation.
 *
 * Builds a real two-bone limb, reproduces the battery-4.2 gap
 * (parented to an armature with NO weights — now visible in the
 * audit), fixes it with batch weights, and proves deformation on
 * the evaluated mesh.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { blenderPost, startBlender, stopBlender } from "../bootstrap.js";

type Data = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

async function selectHeight(objectName: string, min: number, max: number): Promise<number[]> {
  const res = await blenderPost("/mesh/select_vertices", {
    objectName, mode: "height", axis: "z", minValue: min, maxValue: max, space: "local",
  });
  expect(res.ok).toBe(true);
  return (res.data as Data).indices as number[];
}

beforeAll(async () => {
  await startBlender();
  await blenderPost("/file/new", {});
  // Limb mesh: a tall cube subdivided so it has interior vertices.
  await blenderPost("/object/create", { type: "CUBE", name: "Limb", size: 1, location: [0, 0, 1], scale: [0.4, 0.4, 2] });
  await blenderPost("/mesh/subdivide", { objectName: "Limb", numberCuts: 3 });
  // Two-bone armature along Z.
  await blenderPost("/armature/create", { name: "Arm" });
  await blenderPost("/bone/add", { armatureObjectName: "Arm", name: "Root", head: [0, 0, 0], tail: [0, 0, 1] });
  await blenderPost("/bone/add", { armatureObjectName: "Arm", name: "Tip", head: [0, 0, 1], tail: [0, 0, 2], parentName: "Root" });
  await blenderPost("/bone/add", { armatureObjectName: "Arm", name: "Unused", head: [1, 0, 0], tail: [1, 0, 1] });
  // Parent with modifier only — the battery-4.2 state (no weights).
  await blenderPost("/mesh/parent_to_armature", { meshObjectName: "Limb", armatureObjectName: "Arm" });
}, 180_000);

afterAll(async () => {
  await stopBlender();
});

describe("weight audit (Phase 8)", () => {
  it("the 4.2 gap is visible: parented but fully unweighted", async () => {
    const res = await blenderPost("/vertex_group/inspect_weights", { objectName: "Limb" });
    expect(res.ok).toBe(true);
    const data = res.data as Data;
    expect(data.unweightedVertices).toBe(data.vertexCount);
    expect(data.vertexCount).toBeGreaterThan(8);
    expect(data.bonesWithoutGroup).toEqual(expect.arrayContaining(["Root", "Tip", "Unused"]));
  });

  it("batch set_weights skins the limb; a bad entry rejects everything", async () => {
    const bottom = await selectHeight("Limb", -1.01, -0.001);
    const mid = await selectHeight("Limb", -0.001, 0.001);
    const top = await selectHeight("Limb", 0.001, 1.01);
    expect(bottom.length).toBeGreaterThan(0);
    expect(mid.length).toBeGreaterThan(0);
    expect(top.length).toBeGreaterThan(0);

    const bad = await blenderPost("/vertex_group/set_weights", {
      objectName: "Limb",
      entries: [
        { vertexIndex: bottom[0], groupName: "Root", weight: 1.0 },
        { vertexIndex: 99999, groupName: "Root", weight: 1.0 },
      ],
    });
    expect(bad.ok).toBe(false);
    const stillBare = await blenderPost("/vertex_group/inspect_weights", { objectName: "Limb" });
    expect((stillBare.data as Data).unweightedVertices).toBe((stillBare.data as Data).vertexCount);

    await blenderPost("/vertex_group/create", { objectName: "Limb", name: "Root" });
    await blenderPost("/vertex_group/create", { objectName: "Limb", name: "Tip" });
    // REPLACE sets the weight in that group only — other memberships
    // persist. The middle ring therefore gets an explicit 0.5/0.5
    // blend so every vertex sums to exactly 1.
    const entries = [
      ...bottom.map((i) => ({ vertexIndex: i, groupName: "Root", weight: 1.0 })),
      ...top.map((i) => ({ vertexIndex: i, groupName: "Tip", weight: 1.0 })),
      ...mid.map((i) => ({ vertexIndex: i, groupName: "Root", weight: 0.5 })),
      ...mid.map((i) => ({ vertexIndex: i, groupName: "Tip", weight: 0.5 })),
    ];
    const res = await blenderPost("/vertex_group/set_weights", { objectName: "Limb", entries });
    expect(res.ok).toBe(true);
    expect((res.data as Data).appliedEntries).toBe(entries.length);

    const audit = await blenderPost("/vertex_group/inspect_weights", { objectName: "Limb" });
    const data = audit.data as Data;
    expect(data.unweightedVertices).toBe(0);
    expect(data.unnormalizedVertices).toBe(0);
    expect(data.bonesWithoutGroup).toEqual(["Unused"]);
  });

  it("unnormalized weights are flagged, then normalized", async () => {
    const some = await selectHeight("Limb", -1.01, -0.5);
    await blenderPost("/vertex_group/set_weights", {
      objectName: "Limb",
      entries: some.map((i) => ({ vertexIndex: i, groupName: "Root", weight: 0.3 })),
    });
    const audit = await blenderPost("/vertex_group/inspect_weights", { objectName: "Limb" });
    expect((audit.data as Data).unnormalizedVertices).toBe(some.length);

    const norm = await blenderPost("/vertex_group/normalize_all", { objectName: "Limb" });
    expect(norm.ok).toBe(true);
    expect((norm.data as Data).unnormalizedBefore).toBe(some.length);
    expect((norm.data as Data).unnormalizedAfter).toBe(0);
  });

  it("orphan groups are reported against the armature", async () => {
    await blenderPost("/vertex_group/create", { objectName: "Limb", name: "Ghost" });
    const idx = await selectHeight("Limb", 0.4, 0.51);
    expect(idx.length).toBeGreaterThan(0);
    await blenderPost("/vertex_group/set_weights", {
      objectName: "Limb",
      entries: idx.map((i) => ({ vertexIndex: i, groupName: "Ghost", weight: 0.2, })),
    });
    const audit = await blenderPost("/vertex_group/inspect_weights", { objectName: "Limb" });
    expect((audit.data as Data).orphanGroups).toContain("Ghost");
  });
});

describe("deformation validation (Phase 8)", () => {
  it("posing Tip moves the top and nothing weighted stays behind", async () => {
    const res = await blenderPost("/armature/validate_deformation", {
      objectName: "Limb",
      // Two axes: with a single-axis rotation, vertices sitting
      // exactly on the rotation axis legitimately do not move.
      poses: [{ boneName: "Tip", rotationEuler: [0.9, 0.9, 0] }],
    });
    expect(res.ok).toBe(true);
    const pose = (res.data as Data).poses[0] as Data;
    expect(pose.movedVertices).toBeGreaterThan(0);
    expect(pose.maxDisplacement).toBeGreaterThan(0.1);
    expect(pose.staticWeightedVertices).toBe(0);
    expect(pose.nanVertices).toBe(0);
    expect((res.data as Data).poseRestored).toBe(true);
  });

  it("the pose is really restored (rest bbox unchanged afterwards)", async () => {
    const before = await blenderPost("/mesh/inspect", { objectName: "Limb" });
    await blenderPost("/armature/validate_deformation", {
      objectName: "Limb",
      poses: [{ boneName: "Root", rotationEuler: [0.8, 0, 0] }],
    });
    const after = await blenderPost("/mesh/inspect", { objectName: "Limb" });
    expect(JSON.stringify((after.data as Data).boundingBoxWorld)).toBe(
      JSON.stringify((before.data as Data).boundingBoxWorld),
    );
  });

  it("disconnected influence is detected (weights naming a bone of another armature)", async () => {
    await blenderPost("/armature/create", { name: "OtherArm" });
    await blenderPost("/bone/add", { armatureObjectName: "OtherArm", name: "Tip", head: [5, 5, 0], tail: [5, 5, 1] });
    const res = await blenderPost("/armature/validate_deformation", {
      objectName: "Limb",
      armatureName: "OtherArm",
      poses: [{ boneName: "Tip", rotationEuler: [0, 0.9, 0] }],
    });
    expect(res.ok).toBe(true);
    const pose = (res.data as Data).poses[0] as Data;
    // The mesh is driven by "Arm", not "OtherArm": nothing can move,
    // and every strongly weighted vertex counts as disconnected.
    expect(pose.movedVertices).toBe(0);
    expect(pose.staticWeightedVertices).toBeGreaterThan(0);
    expect((res.warnings as string[]).join(" ")).toContain("disconnected");
  });
});

describe("weight transfer (Phase 8)", () => {
  it("nearest-vertex transfer skins a fresh mesh", async () => {
    await blenderPost("/object/create", { type: "CUBE", name: "LimbCopy", size: 1, location: [0, 0, 1], scale: [0.4, 0.4, 2] });
    await blenderPost("/mesh/subdivide", { objectName: "LimbCopy", numberCuts: 3 });
    const res = await blenderPost("/vertex_group/transfer_weights", {
      sourceName: "Limb",
      targetName: "LimbCopy",
    });
    expect(res.ok).toBe(true);
    expect((res.data as Data).groupsCreated).toEqual(expect.arrayContaining(["Root", "Tip"]));
    const audit = await blenderPost("/vertex_group/inspect_weights", { objectName: "LimbCopy" });
    expect((audit.data as Data).unweightedVertices).toBe(0);
  });
});
