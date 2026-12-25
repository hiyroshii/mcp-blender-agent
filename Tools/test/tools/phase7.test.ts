/**
 * Phase 7 — dynamic socket discovery, batch Principled edits,
 * texture management, bake validation.
 *
 * The discovery tests pin the battery-4.2 lesson: socket names are
 * read from the running Blender ('Sheen Tint' exists, 'Sheen Color'
 * does not), never assumed.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { blenderPost, startBlender, stopBlender } from "../bootstrap.js";

type Data = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

beforeAll(async () => {
  await startBlender();
  await blenderPost("/file/new", {});
  await blenderPost("/material/create", { name: "Glass" });
}, 120_000);

afterAll(async () => {
  await stopBlender();
});

describe("dynamic socket discovery (Phase 7)", () => {
  it("shader_node_inspect returns the Principled sockets with defaults", async () => {
    const res = await blenderPost("/shader_node/inspect", {
      materialName: "Glass",
      nodeName: "Principled BSDF",
    });
    expect(res.ok).toBe(true);
    const node = (res.data as Data).nodes[0] as Data;
    const inputs = node.inputs as Data[];
    const byName = new Map(inputs.map((i) => [i.name as string, i]));
    expect(byName.get("Base Color")?.type).toBe("RGBA");
    (byName.get("Base Color")?.defaultValue as number[]).forEach((v, i) =>
      expect(v).toBeCloseTo([0.8, 0.8, 0.8, 1][i], 4),
    );
    expect(byName.get("Roughness")?.type).toBe("VALUE");
    // The 4.2 lesson, pinned: Tint exists, Color does not.
    expect(byName.has("Sheen Tint")).toBe(true);
    expect(byName.has("Sheen Color")).toBe(false);
    expect(byName.has("Transmission Weight")).toBe(true);
    expect(inputs.length).toBeGreaterThan(20);
  });

  it("whole-tree inspect covers every node", async () => {
    const res = await blenderPost("/shader_node/inspect", { materialName: "Glass" });
    const types = ((res.data as Data).nodes as Data[]).map((n) => n.type);
    expect(types).toContain("ShaderNodeBsdfPrincipled");
    expect(types).toContain("ShaderNodeOutputMaterial");
  });
});

describe("batch Principled edits (Phase 7)", () => {
  it("sets several sockets in one validated call (transmission recipe)", async () => {
    const res = await blenderPost("/material/set_principled_inputs", {
      materialName: "Glass",
      inputs: {
        "Transmission Weight": 1.0,
        Roughness: 0.05,
        "Base Color": [0.9, 0.95, 1.0],
      },
    });
    expect(res.ok).toBe(true);
    const applied = (res.data as Data).applied as Data;
    expect(applied["Transmission Weight"]).toBe(1.0);
    expect(applied["Roughness"]).toBeCloseTo(0.05, 5);
    (applied["Base Color"] as number[]).forEach((v, i) =>
      expect(v).toBeCloseTo([0.9, 0.95, 1.0, 1][i], 4),
    );
  });

  it("an unknown socket rejects the whole batch atomically, listing real names", async () => {
    await blenderPost("/material/set_principled_inputs", {
      materialName: "Glass",
      inputs: { Roughness: 0.42 },
    });
    const res = await blenderPost("/material/set_principled_inputs", {
      materialName: "Glass",
      inputs: { Roughness: 0.99, "Sheen Color": [1, 0, 0, 1] },
    });
    expect(res.ok).toBe(false);
    expect(res.errorCode).toBe("INVALID_INPUT");
    expect(res.message).toContain("Sheen Tint");
    // Nothing was applied: Roughness kept its previous value.
    const inspect = await blenderPost("/material/inspect", { materialName: "Glass" });
    const inputs = ((inspect.data as Data).principled as Data).inputs as Data[];
    expect(inputs.find((i) => i.name === "Roughness")?.defaultValue).toBeCloseTo(0.42, 5);
  });

  it("a wrongly shaped value is rejected before applying", async () => {
    const res = await blenderPost("/material/set_principled_inputs", {
      materialName: "Glass",
      inputs: { Roughness: [1, 2, 3] },
    });
    expect(res.ok).toBe(false);
    expect(res.errorCode).toBe("INVALID_INPUT");
  });

  it("material_inspect reports sharing; edits warn when shared", async () => {
    await blenderPost("/object/create", { type: "CUBE", name: "UserA", size: 1 });
    await blenderPost("/object/create", { type: "CUBE", name: "UserB", size: 1, location: [3, 0, 0] });
    await blenderPost("/material/assign_to_object", { objectName: "UserA", materialName: "Glass" });
    await blenderPost("/material/assign_to_object", { objectName: "UserB", materialName: "Glass" });
    const inspect = await blenderPost("/material/inspect", { materialName: "Glass" });
    expect((inspect.data as Data).users).toBeGreaterThanOrEqual(2);
    const edit = await blenderPost("/material/set_principled_inputs", {
      materialName: "Glass",
      inputs: { Metallic: 0.1 },
    });
    expect((edit.warnings as string[]).join(" ")).toContain("shared");
  });
});

describe("texture management (Phase 7)", () => {
  it("list/inspect/set_colorspace round-trip", async () => {
    await blenderPost("/bake/setup_target_image", {
      objectName: "UserA",
      materialName: "Glass",
      imageName: "BakeTex",
      width: 256,
      height: 256,
    });
    const list = await blenderPost("/image/list", {});
    const names = ((list.data as Data).images as Data[]).map((i) => i.name);
    expect(names).toContain("BakeTex");

    const set = await blenderPost("/image/set_colorspace", {
      imageName: "BakeTex",
      colorspace: "Non-Color",
    });
    expect(set.ok).toBe(true);
    const inspect = await blenderPost("/image/inspect", { imageName: "BakeTex" });
    expect((inspect.data as Data).colorspace).toBe("Non-Color");
    expect((inspect.data as Data).size).toEqual([256, 256]);

    const bad = await blenderPost("/image/set_colorspace", {
      imageName: "BakeTex",
      colorspace: "Definitely Not A Colorspace",
    });
    expect(bad.ok).toBe(false);
    expect(bad.errorCode).toBe("INVALID_INPUT");
  });
});

describe("bake validation (Phase 7)", () => {
  it("validate reports each missing piece separately", async () => {
    await blenderPost("/object/create", { type: "CUBE", name: "BareCube", size: 1, location: [-3, 0, 0] });
    const bare = await blenderPost("/bake/validate", { objectName: "BareCube" });
    const checks = Object.fromEntries(
      ((bare.data as Data).checks as Data[]).map((c) => [c.name, c.ok]),
    );
    expect((bare.data as Data).ready).toBe(false);
    expect(checks.isMesh).toBe(true);
    expect(checks.hasUVLayer).toBe(true); // a fresh cube has UVs
    expect(checks.hasMaterial).toBe(false);
    expect(checks.hasActiveImageNode).toBe(false);

    const ready = await blenderPost("/bake/validate", { objectName: "UserA" });
    expect((ready.data as Data).ready).toBe(true);
    expect(((ready.data as Data).targetImage as Data).imageName).toBe("BakeTex");
  });

  it("bake_run with verify proves the image changed", async () => {
    await blenderPost("/material/set_principled", {
      materialName: "Glass",
      emissionColor: [1, 0.4, 0.1, 1],
      emissionStrength: 2.0,
    });
    const res = await blenderPost(
      "/bake/run",
      { objectName: "UserA", type: "EMIT", verify: true },
      300_000,
    );
    expect(res.ok).toBe(true);
    const verification = (res.data as Data).verification as Data;
    expect(verification.targetImage).toBe("BakeTex");
    expect(verification.imageChanged).toBe(true);
    expect((verification.after as Data).nonBlackFraction).toBeGreaterThan(0.1);
  }, 300_000);
});
