import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { blenderPost, startBlender, stopBlender } from "../bootstrap.js";

let workDir: string;

describe("file save/save_as/open/pack_all/unpack_all/append_data", () => {
  beforeAll(async () => {
    await startBlender();
    workDir = mkdtempSync(join(tmpdir(), "blender-file-"));
    await blenderPost("/object/create", { type: "CUBE", name: "SaveCube" });
  }, 90_000);

  afterAll(async () => {
    await stopBlender();
    if (workDir && existsSync(workDir)) {
      rmSync(workDir, { recursive: true, force: true });
    }
  });

  it("saves with save_as then plain save", async () => {
    const filepath = join(workDir, "scene.blend");
    const saveAs = await blenderPost<{ filepath: string }>("/file/save_as", { filepath });
    expect(saveAs.ok).toBe(true);
    expect(existsSync(filepath)).toBe(true);

    const save = await blenderPost("/file/save", {});
    expect(save.ok).toBe(true);
  });

  it("rejects save_as with no filepath", async () => {
    const res = await blenderPost("/file/save_as", {});
    expect(res.ok).toBe(false);
    expect(res.errorCode).toBe("INVALID_INPUT");
  });

  it("packs all then unpacks USE_LOCAL", async () => {
    const pack = await blenderPost("/file/pack_all", {});
    expect(pack.ok).toBe(true);
    const unpack = await blenderPost("/file/unpack_all", { method: "USE_LOCAL" });
    expect(unpack.ok).toBe(true);
  });

  it("appends object graphs from distinct sources, including shared data, rig, keys, materials and hierarchy", async () => {
    const source = join(workDir, "scene.blend");
    const secondSource = join(workDir, "second-source.blend");
    await blenderPost("/collection/create", { name: "AppendCollection" });
    await blenderPost("/material/create", { name: "AppendMaterial", useNodes: true });
    await blenderPost("/material/assign_to_object", { objectName: "SaveCube", materialName: "AppendMaterial" });
    await blenderPost("/object/duplicate_linked", { objectName: "SaveCube", newName: "SaveCubeLinked" });
    await blenderPost("/object/create", { type: "CUBE", name: "SharedSibling" });
    await blenderPost("/object/set_parent", { objectName: "SharedSibling", parentName: "SaveCube", keepWorldTransform: true });
    await blenderPost("/shape_key/add", { objectName: "SaveCube", name: "Smile" });
    await blenderPost("/armature/create", { name: "AppendRig" });
    await blenderPost("/object/create", { type: "CUBE", name: "DuplicateName" });
    await blenderPost("/file/save_as", { filepath: secondSource });
    await blenderPost("/object/set_transform", { objectName: "DuplicateName", location: [8, 0, 0] });
    await blenderPost("/file/save_as", { filepath: source });
    await blenderPost("/file/new", { empty: true });

    await blenderPost("/object/create", { type: "CUBE", name: "DuplicateName" });
    const collisionAppend = await blenderPost<{ appended: string[]; loaded: string[] }>("/file/append_data", {
      filepath: source, datablockType: "Object", names: ["DuplicateName"],
    });
    expect(collisionAppend.ok).toBe(false);
    expect(collisionAppend.errorCode).toBe("INVALID_INPUT");
    const duplicateList = await blenderPost<{ objects: Array<{ name: string }> }>("/object/list", {});
    expect(duplicateList.data?.objects.filter((obj) => obj.name.startsWith("DuplicateName"))).toHaveLength(1);

    await blenderPost("/file/new", { empty: true });
    const sourceTwoAppend = await blenderPost<{ loaded: string[] }>("/file/append_data", {
      filepath: secondSource, datablockType: "Object", names: ["DuplicateName"],
    });
    expect(sourceTwoAppend.ok).toBe(true);
    const sourceTwoRetry = await blenderPost<{ loaded: string[]; alreadyPresent: string[] }>("/file/append_data", {
      filepath: secondSource, datablockType: "Object", names: ["DuplicateName"],
    });
    expect(sourceTwoRetry.data?.loaded).toEqual([]);
    expect(sourceTwoRetry.data?.alreadyPresent).toContain("DuplicateName");
    const otherSourceCollision = await blenderPost("/file/append_data", {
      filepath: source, datablockType: "Object", names: ["DuplicateName"],
    });
    expect(otherSourceCollision.ok).toBe(false);
    expect(otherSourceCollision.errorCode).toBe("INVALID_INPUT");

    await blenderPost("/file/new", { empty: true });

    const first = await blenderPost<{ appended: string[]; loaded: string[]; datablocks: Array<Record<string, unknown>> }>("/file/append_data", {
      filepath: source, datablockType: "Object", names: ["SaveCube", "SaveCubeLinked", "SharedSibling"],
    });
    expect(first.ok).toBe(true);
    expect(first.data?.appended).toContain("SaveCube");
    expect(first.data?.loaded).toContain("SaveCube");
    expect(first.data?.datablocks[0]).toMatchObject({ name: "SaveCube", datablockType: "Object" });
    expect(JSON.stringify(first)).toContain("SaveCube");

    const retry = await blenderPost<{ loaded: string[]; alreadyPresent: string[] }>("/file/append_data", {
      filepath: source, datablockType: "Object", names: ["SaveCube", "SaveCubeLinked", "SharedSibling"],
    });
    expect(retry.ok).toBe(true);
    expect(retry.data?.loaded).toEqual([]);
    expect(retry.data?.alreadyPresent).toContain("SaveCube");
    const objectList = await blenderPost<{ objects: Array<{ name: string }> }>("/object/list", {});
    expect(objectList.data?.objects.map((obj) => obj.name)).toContain("SharedSibling");
    const hierarchy = await blenderPost<{ objects: Array<{ name: string; parent: string | null }> }>("/object/list", {});
    expect(hierarchy.data?.objects.find((obj) => obj.name === "SharedSibling")?.parent).toBe("SaveCube");
    const meshInfo = await blenderPost<{ mesh: { shapeKeys: string[]; materialSlots: Array<{ materialName: string | null }> } }>("/object/get_info", { objectName: "SaveCube" });
    expect(meshInfo.data?.mesh.shapeKeys).toContain("Smile");
    expect(meshInfo.data?.mesh.materialSlots.map((slot) => slot.materialName)).toContain("AppendMaterial");
    await blenderPost("/shape_key/add", { objectName: "SaveCube", name: "SharedDataProof" });
    const linkedInfo = await blenderPost<{ mesh: { shapeKeys: string[] } }>("/object/get_info", { objectName: "SaveCubeLinked" });
    expect(linkedInfo.data?.mesh.shapeKeys).toContain("SharedDataProof");

    const rig = await blenderPost("/file/append_data", { filepath: source, datablockType: "Object", names: ["AppendRig"] });
    expect(rig.ok).toBe(true);
    const mesh = await blenderPost("/file/append_data", { filepath: source, datablockType: "Object", names: ["SaveCube"] });
    expect(mesh.ok).toBe(true);
    const rigInfo = await blenderPost<{ type: string }>('/object/get_info', { objectName: "AppendRig" });
    expect(rigInfo.data?.type).toBe("ARMATURE");

    const collection = await blenderPost<{ appended: string[] }>("/file/append_data", {
      filepath: source, datablockType: "Collection", names: ["AppendCollection"],
    });
    expect(collection.ok).toBe(true);
    expect(collection.data?.appended).toContain("AppendCollection");


    const materialRetry = await blenderPost<{ appended: string[] }>("/file/append_data", {
      filepath: source, datablockType: "Material", names: ["AppendMaterial"],
    });
    expect(materialRetry.ok).toBe(true);
    expect(materialRetry.data?.appended).toContain("AppendMaterial");
  }, 90_000);

  it("rejects append_data with missing filepath/names", async () => {
    const res = await blenderPost("/file/append_data", {});
    expect(res.ok).toBe(false);
    expect(res.errorCode).toBe("INVALID_INPUT");
  });

  it("rejects append_data with non-existent file", async () => {
    const res = await blenderPost("/file/append_data", {
      filepath: join(workDir, "missing.blend"),
      datablockType: "Object",
      names: ["X"],
    });
    expect(res.ok).toBe(false);
    expect(res.errorCode).toBe("INVALID_INPUT");
  });

  it("rejects open with missing file", async () => {
    const res = await blenderPost("/file/open", {
      filepath: join(workDir, "does_not_exist.blend"),
    });
    expect(res.ok).toBe(false);
    expect(res.errorCode).toBe("INVALID_INPUT");
  });
});
