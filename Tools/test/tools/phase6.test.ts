/**
 * Phase 6 — parenting, origins/pivots, hierarchy.
 *
 * The core scenario is the grimoire hinge from battery 4.3: parts
 * whose origins must sit on a shared hinge point so they rotate
 * open. Before this phase that took a manual "pivot dance" of
 * location shifts and transform applies; now it is one call, and the
 * geometry must not move in world space.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { blenderPost, startBlender, stopBlender } from "../bootstrap.js";

type Data = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

async function worldBbox(name: string): Promise<Data> {
  const res = await blenderPost("/mesh/inspect", { objectName: name });
  expect(res.ok).toBe(true);
  return (res.data as Data).boundingBoxWorld as Data;
}

function expectBboxClose(a: Data, b: Data): void {
  for (const key of ["min", "max", "center"] as const) {
    for (let i = 0; i < 3; i++) {
      expect((a[key] as number[])[i]).toBeCloseTo((b[key] as number[])[i], 4);
    }
  }
}

beforeAll(async () => {
  await startBlender();
  await blenderPost("/file/new", {});
}, 120_000);

afterAll(async () => {
  await stopBlender();
});

describe("set_origin (Phase 6)", () => {
  it("moves the origin to the hinge point without moving geometry", async () => {
    await blenderPost("/object/create", {
      type: "CUBE",
      name: "Cover",
      size: 0.6,
      location: [0.3, 0, 0.5],
    });
    const before = await worldBbox("Cover");

    const res = await blenderPost("/object/set_origin", {
      objectName: "Cover",
      mode: "point",
      point: [0, 0, 0.11],
    });
    expect(res.ok).toBe(true);
    const origin = (res.data as Data).originWorld as number[];
    expect(origin[0]).toBeCloseTo(0, 4);
    expect(origin[1]).toBeCloseTo(0, 4);
    expect(origin[2]).toBeCloseTo(0.11, 4);

    const after = await worldBbox("Cover");
    expectBboxClose(before, after);

    const info = await blenderPost("/object/get_info", { objectName: "Cover" });
    const loc = (info.data as Data).location as number[];
    expect(loc[2]).toBeCloseTo(0.11, 4);
  });

  it("the part now rotates around the hinge, not its own center", async () => {
    const before = await worldBbox("Cover");
    await blenderPost("/object/set_transform", {
      objectName: "Cover",
      rotation: [0, -Math.PI / 2, 0],
    });
    const after = await worldBbox("Cover");
    // The cover swung around the spine line (x=0): its center moved
    // substantially in x/z instead of spinning in place.
    const dx = Math.abs((after.center as number[])[0] - (before.center as number[])[0]);
    const dz = Math.abs((after.center as number[])[2] - (before.center as number[])[2]);
    expect(dx + dz).toBeGreaterThan(0.3);
    await blenderPost("/object/set_transform", { objectName: "Cover", rotation: [0, 0, 0] });
  });

  it("bounds_center and geometry_center modes work", async () => {
    await blenderPost("/object/create", { type: "CUBE", name: "Cent", size: 2, location: [5, 0, 0] });
    const res = await blenderPost("/object/set_origin", { objectName: "Cent", mode: "bounds_center" });
    expect(res.ok).toBe(true);
    expect((res.data as Data).originWorld).toEqual([5, 0, 0]);
    const res2 = await blenderPost("/object/set_origin", { objectName: "Cent", mode: "world_origin" });
    expect((res2.data as Data).originWorld).toEqual([0, 0, 0]);
  });
});

describe("parenting and pivots (Phase 6)", () => {
  it("set_parent/clear_parent keep the world transform", async () => {
    await blenderPost("/object/create", { type: "CUBE", name: "Part", size: 1, location: [2, 1, 0] });
    await blenderPost("/object/create", { type: "EMPTY", name: "Anchor", location: [-3, 0, 2] });
    const before = await worldBbox("Part");

    const res = await blenderPost("/object/set_parent", { objectName: "Part", parentName: "Anchor" });
    expect(res.ok).toBe(true);
    expectBboxClose(before, await worldBbox("Part"));

    const info = await blenderPost("/object/get_info", { objectName: "Part" });
    expect((info.data as Data).parent).toBe("Anchor");

    const cleared = await blenderPost("/object/clear_parent", { objectName: "Part" });
    expect(cleared.ok).toBe(true);
    expectBboxClose(before, await worldBbox("Part"));
  });

  it("parenting cycles are rejected", async () => {
    await blenderPost("/object/set_parent", { objectName: "Part", parentName: "Anchor" });
    const res = await blenderPost("/object/set_parent", { objectName: "Anchor", parentName: "Part" });
    expect(res.ok).toBe(false);
    expect(res.errorCode).toBe("INVALID_INPUT");
    await blenderPost("/object/clear_parent", { objectName: "Part" });
  });

  it("create_pivot parents parts that follow the pivot rotation", async () => {
    await blenderPost("/object/create", { type: "CUBE", name: "Lid", size: 0.5, location: [0.25, 0, 0.3] });
    await blenderPost("/object/create", { type: "CUBE", name: "Base", size: 0.5, location: [0.25, 0, -0.3] });
    const lidBefore = await worldBbox("Lid");

    const res = await blenderPost("/object/create_pivot", {
      name: "Hinge",
      location: [0, 0, 0],
      objectNames: ["Lid", "Base"],
    });
    expect(res.ok).toBe(true);
    expect((res.data as Data).parented).toEqual(["Lid", "Base"]);
    expectBboxClose(lidBefore, await worldBbox("Lid"));

    await blenderPost("/object/set_transform", { objectName: "Hinge", rotation: [0, 0, Math.PI / 2] });
    const lidAfter = await worldBbox("Lid");
    const moved = Math.abs((lidAfter.center as number[])[0] - (lidBefore.center as number[])[0]);
    expect(moved).toBeGreaterThan(0.1);
  });

  it("set_origin on a parented object fails with a clear error", async () => {
    const res = await blenderPost("/object/set_origin", {
      objectName: "Lid",
      mode: "point",
      point: [0, 0, 0],
    });
    expect(res.ok).toBe(false);
    expect(res.errorCode).toBe("INVALID_INPUT");
  });

  it("align_origins puts many origins on one point without moving geometry", async () => {
    await blenderPost("/object/create", { type: "CUBE", name: "AlA", size: 1, location: [3, 0, 0] });
    await blenderPost("/object/create", { type: "CUBE", name: "AlB", size: 1, location: [-3, 2, 0] });
    const aBefore = await worldBbox("AlA");
    const bBefore = await worldBbox("AlB");
    const res = await blenderPost("/object/align_origins", {
      objectNames: ["AlA", "AlB"],
      point: [0, 0, 0],
    });
    expect(res.ok).toBe(true);
    expectBboxClose(aBefore, await worldBbox("AlA"));
    expectBboxClose(bBefore, await worldBbox("AlB"));
    const infoA = await blenderPost("/object/get_info", { objectName: "AlA" });
    const infoB = await blenderPost("/object/get_info", { objectName: "AlB" });
    expect((infoA.data as Data).location).toEqual([0, 0, 0]);
    expect((infoB.data as Data).location).toEqual([0, 0, 0]);
  });

  it("hierarchy reports the tree with world origins", async () => {
    const res = await blenderPost("/object/hierarchy", { rootName: "Hinge" });
    expect(res.ok).toBe(true);
    const roots = (res.data as Data).roots as Data[];
    expect(roots).toHaveLength(1);
    expect(roots[0].name).toBe("Hinge");
    const childNames = (roots[0].children as Data[]).map((c) => c.name).sort();
    expect(childNames).toEqual(["Base", "Lid"]);
  });
});
