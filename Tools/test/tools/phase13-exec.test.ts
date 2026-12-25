/**
 * Phase 13 — the addon's second lock, opened on purpose.
 *
 * With BLENDER_AGENT_ALLOW_EXEC_PYTHON=1 in the addon environment
 * (set here before startBlender; the harness passes this process's
 * env through), exec actually runs — and every execution returns
 * its audit fingerprint (SHA-256 + byte size of the code). The
 * default-disabled behaviour stays pinned by exec-python.test.ts.
 * Kept in its own file so the flag never leaks into other suites.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { blenderPost, startBlender, stopBlender } from "../bootstrap.js";

type Data = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

beforeAll(async () => {
  process.env.BLENDER_AGENT_ALLOW_EXEC_PYTHON = "1";
  await startBlender();
  await blenderPost("/file/new", {});
}, 180_000);

afterAll(async () => {
  await stopBlender();
  delete process.env.BLENDER_AGENT_ALLOW_EXEC_PYTHON;
});

describe("hybrid exec with the addon flag on (Phase 13)", () => {
  it("status reports the gate open", async () => {
    const res = await blenderPost("/exec/status", {});
    expect(res.ok).toBe(true);
    expect((res.data as Data).execPythonAllowed).toBe(true);
  });

  it("executes code, returns _result/stdout and the audit fingerprint", async () => {
    const code = [
      "import bpy",
      "bpy.ops.mesh.primitive_cube_add(location=(9, 9, 9))",
      "obj = bpy.context.object",
      "obj.name = 'HybridCube'",
      "print('created', obj.name)",
      "_result = obj.name",
    ].join("\n");
    const res = await blenderPost("/exec/python", { code });
    expect(res.ok).toBe(true);
    const data = res.data as Data;
    expect(data.result).toContain("HybridCube");
    expect(data.stdout).toContain("created HybridCube");
    expect(data.codeSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(data.codeBytes).toBe(Buffer.byteLength(code, "utf-8"));
    const list = await blenderPost("/object/list", {});
    const names = JSON.stringify(list.data);
    expect(names).toContain("HybridCube");
  });
});
