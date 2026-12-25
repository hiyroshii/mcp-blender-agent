/**
 * Phase 5 — primitive parametrization fixes, mesh inspection/editing,
 * curves & text, modifier inspection. Bridge-level integration tests
 * against a live Blender (the TS tools are thin passthroughs).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { blenderPost, startBlender, stopBlender } from "../bootstrap.js";

type Data = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

beforeAll(async () => {
  await startBlender();
  await blenderPost("/file/new", {});
}, 120_000);

afterAll(async () => {
  await stopBlender();
});

describe("primitive parametrization (Phase 5)", () => {
  it("TORUS creation works (upstream scale-kwarg bug fixed)", async () => {
    const res = await blenderPost("/object/create", { type: "TORUS", name: "TorusP5", size: 2 });
    expect(res.ok).toBe(true);
    expect((res.data as Data).type).toBe("MESH");
  });

  it("CYLINDER honors the depth parameter instead of the fixed 2.0", async () => {
    const res = await blenderPost("/object/create", {
      type: "CYLINDER",
      name: "CylP5",
      size: 1,
      depth: 3.5,
    });
    expect(res.ok).toBe(true);
    const info = await blenderPost("/object/get_info", { objectName: "CylP5" });
    const dims = (info.data as Data).dimensions as number[];
    expect(dims[2]).toBeCloseTo(3.5, 3);
  });

  it("CONE honors depth and radius2", async () => {
    const res = await blenderPost("/object/create", {
      type: "CONE",
      name: "ConeP5",
      size: 2,
      depth: 1,
      radius2: 0.5,
    });
    expect(res.ok).toBe(true);
    const info = await blenderPost("/object/get_info", { objectName: "ConeP5" });
    const dims = (info.data as Data).dimensions as number[];
    expect(dims[2]).toBeCloseTo(1, 3);
  });
});

describe("mesh inspection and vertex editing (Phase 5)", () => {
  it("mesh_inspect reports a clean closed cube", async () => {
    await blenderPost("/object/create", { type: "CUBE", name: "CubeP5", size: 2 });
    const res = await blenderPost("/mesh/inspect", { objectName: "CubeP5" });
    expect(res.ok).toBe(true);
    const d = res.data as Data;
    expect(d.vertices).toBe(8);
    expect(d.faces).toBe(6);
    expect(d.faceTypes.quads).toBe(6);
    expect(d.nonManifoldEdges).toBe(0);
    expect(d.looseParts).toBe(1);
    expect(d.isClosed).toBe(true);
    expect(d.volume).toBeCloseTo(8, 3);
    expect(d.normalsFlippedLikely).toBe(false);
  });

  it("mesh_select_vertices finds the top half by bbox, height and normal", async () => {
    const bbox = await blenderPost("/mesh/select_vertices", {
      objectName: "CubeP5",
      mode: "bbox",
      min: [-2, -2, 0],
      max: [2, 2, 2],
    });
    expect((bbox.data as Data).count).toBe(4);

    const height = await blenderPost("/mesh/select_vertices", {
      objectName: "CubeP5",
      mode: "height",
      axis: "z",
      minValue: 0,
    });
    expect((height.data as Data).count).toBe(4);

    // Vertex normals are corner-averaged on a cube (dot ≈ 0.577 for
    // the top corners), so the threshold is 0.5, not 0.9.
    const normal = await blenderPost("/mesh/select_vertices", {
      objectName: "CubeP5",
      mode: "normal",
      direction: [0, 0, 1],
      minDot: 0.5,
    });
    expect((normal.data as Data).count).toBe(4);
  });

  it("mesh_move_vertices moves only the given indices; dryRun mutates nothing", async () => {
    const sel = await blenderPost("/mesh/select_vertices", {
      objectName: "CubeP5",
      mode: "height",
      axis: "z",
      minValue: 0,
    });
    const indices = (sel.data as Data).indices as number[];

    const dry = await blenderPost("/mesh/move_vertices", {
      objectName: "CubeP5",
      indices,
      offset: [0, 0, 5],
      dryRun: true,
    });
    expect(dry.ok).toBe(true);
    let insp = await blenderPost("/mesh/inspect", { objectName: "CubeP5" });
    expect((insp.data as Data).boundingBoxLocal.size[2]).toBeCloseTo(2, 3);

    const moved = await blenderPost("/mesh/move_vertices", {
      objectName: "CubeP5",
      indices,
      offset: [0, 0, 1],
    });
    expect(moved.ok).toBe(true);
    expect((moved.data as Data).moved).toBe(4);
    insp = await blenderPost("/mesh/inspect", { objectName: "CubeP5" });
    expect((insp.data as Data).boundingBoxLocal.size[2]).toBeCloseTo(3, 3);
  });

  it("mesh_move_vertices rejects out-of-range indices", async () => {
    const res = await blenderPost("/mesh/move_vertices", {
      objectName: "CubeP5",
      indices: [9999],
      offset: [0, 0, 1],
    });
    expect(res.ok).toBe(false);
    expect(res.errorCode).toBe("INVALID_INPUT");
  });
});

describe("curves, text and conversion (Phase 5)", () => {
  it("curve_create builds a POLY curve through the points", async () => {
    const res = await blenderPost("/curve/create", {
      name: "CurveP5",
      points: [
        [0, 0, 0],
        [1, 0, 1],
        [2, 0, 0],
      ],
      bevelDepth: 0.05,
    });
    expect(res.ok).toBe(true);
    expect((res.data as Data).type).toBe("CURVE");
    expect((res.data as Data).pointCount).toBe(3);
  });

  it("text_create makes a FONT object and it converts to a real mesh", async () => {
    const res = await blenderPost("/text/create", { name: "TextP5", text: "AB", size: 1, extrude: 0.1 });
    expect(res.ok).toBe(true);
    expect((res.data as Data).type).toBe("FONT");

    const conv = await blenderPost("/object/convert_to_mesh", { objectName: "TextP5" });
    expect(conv.ok).toBe(true);
    expect((conv.data as Data).type).toBe("MESH");
    expect((conv.data as Data).vertices).toBeGreaterThan(0);
    expect((conv.data as Data).faces).toBeGreaterThan(0);
  });

  it("converting an already-mesh object is rejected", async () => {
    const res = await blenderPost("/object/convert_to_mesh", { objectName: "CubeP5" });
    expect(res.ok).toBe(false);
    expect(res.errorCode).toBe("INVALID_INPUT");
  });
});

describe("modifier inspection (Phase 5)", () => {
  it("modifier_inspect shows the stack and the evaluated result", async () => {
    await blenderPost("/object/create", { type: "CUBE", name: "ModP5", size: 1 });
    await blenderPost("/modifier/add", {
      objectName: "ModP5",
      type: "SUBSURF",
      params: { levels: 2 },
    });
    const res = await blenderPost("/modifier/inspect", { objectName: "ModP5" });
    expect(res.ok).toBe(true);
    const d = res.data as Data;
    expect(d.modifiers).toHaveLength(1);
    expect(d.modifiers[0].type).toBe("SUBSURF");
    expect(d.modifiers[0].properties.levels).toBe(2);
    expect(d.evaluated.vertices).toBeGreaterThan(8);
  });
});
