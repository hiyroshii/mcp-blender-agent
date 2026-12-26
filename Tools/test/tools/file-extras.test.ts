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

  it("appends Object, Collection and Material with JSON-safe success and idempotent retry", async () => {
    const source = join(workDir, "scene.blend");
    await blenderPost("/collection/create", { name: "AppendCollection" });
    await blenderPost("/material/create", { name: "AppendMaterial", useNodes: true });
    await blenderPost("/material/assign_to_object", { objectName: "SaveCube", materialName: "AppendMaterial" });
    await blenderPost("/file/save_as", { filepath: source });
    await blenderPost("/file/new", { empty: true });

    const first = await blenderPost<{ appended: string[]; loaded: string[]; datablocks: Array<Record<string, unknown>> }>("/file/append_data", {
      filepath: source, datablockType: "Object", names: ["SaveCube"],
    });
    expect(first.ok).toBe(true);
    expect(first.data?.appended).toContain("SaveCube");
    expect(first.data?.loaded).toContain("SaveCube");
    expect(first.data?.datablocks[0]).toMatchObject({ name: "SaveCube", datablockType: "Object" });
    expect(JSON.stringify(first)).toContain("SaveCube");

    const retry = await blenderPost<{ loaded: string[]; alreadyPresent: string[] }>("/file/append_data", {
      filepath: source, datablockType: "Object", names: ["SaveCube"],
    });
    expect(retry.ok).toBe(true);
    expect(retry.data?.loaded).toEqual([]);
    expect(retry.data?.alreadyPresent).toContain("SaveCube");

    const collection = await blenderPost<{ appended: string[] }>("/file/append_data", {
      filepath: source, datablockType: "Collection", names: ["AppendCollection"],
    });
    expect(collection.ok).toBe(true);
    expect(collection.data?.appended).toContain("AppendCollection");

    const material = await blenderPost<{ appended: string[] }>("/file/append_data", {
      filepath: source, datablockType: "Material", names: ["AppendMaterial"],
    });
    expect(material.ok).toBe(true);
    expect(material.data?.appended).toContain("AppendMaterial");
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
