/**
 * Phase 6.1 — robustness of the Phase 5/6 features.
 *
 * Every case here corresponds to a risk identified in the 6.1 audit:
 * silent corruption must become an explicit rejection, and world
 * preservation must hold (or be reported) within 1e-4.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { dirname, resolve, join } from "node:path";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { blenderPost, startBlender, stopBlender } from "../bootstrap.js";

type Data = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const ADDON = `http://127.0.0.1:${process.env.BLENDER_PORT ?? "9877"}`;

async function rawPost(path: string, bodyText: string): Promise<Data> {
  const token = readFileSync(process.env.BLENDER_AGENT_TOKEN_FILE ?? join(homedir(), ".blender-agent", "token"), "utf-8").trim();
  const res = await fetch(`${ADDON}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: bodyText,
  });
  return (await res.json()) as Data;
}

async function bboxOf(name: string): Promise<number[]> {
  const res = await blenderPost("/mesh/inspect", { objectName: name });
  const b = (res.data as Data).boundingBoxWorld as Data;
  return [...(b.min as number[]), ...(b.max as number[])];
}

function expectClose(a: number[], b: number[], tol = 1e-4): void {
  expect(a.length).toBe(b.length);
  a.forEach((v, i) => expect(Math.abs(v - b[i])).toBeLessThanOrEqual(tol));
}

beforeAll(async () => {
  await startBlender();
  await blenderPost("/file/new", {});
}, 120_000);

afterAll(async () => {
  await stopBlender();
});

describe("set_origin robustness (6.1)", () => {
  it("preserves world geometry with rotation, non-uniform and negative scale", async () => {
    await blenderPost("/object/create", {
      type: "CUBE", name: "HardCase", size: 2, location: [1, 2, 3],
      rotation: [0.3, 0.5, 0.7], scale: [2, 0.5, -1],
    });
    const before = await bboxOf("HardCase");
    const res = await blenderPost("/object/set_origin", {
      objectName: "HardCase", mode: "point", point: [0.5, 0.5, 0.5],
    });
    expect(res.ok).toBe(true);
    expect((res.data as Data).baseGeometryPreserved).toBe(true);
    expectClose(await bboxOf("HardCase"), before);
  });

  it("rejects shared-mesh objects instead of moving the other users", async () => {
    await blenderPost("/object/create", { type: "CUBE", name: "SharedA", size: 1 });
    // Link a second object to the same datablock via a linked duplicate route:
    const dup = await blenderPost("/object/duplicate_linked", { objectName: "SharedA", newName: "SharedB" });
    expect(dup.ok).toBe(true);
    await blenderPost("/object/set_transform", { objectName: "SharedB", location: [5, 0, 0] });
    const bBefore = await bboxOf("SharedB");
    const res = await blenderPost("/object/set_origin", {
      objectName: "SharedA", mode: "point", point: [1, 1, 1],
    });
    expect(res.ok).toBe(false);
    expect(res.errorCode).toBe("INVALID_INPUT");
    expect(res.message).toContain("shares its data");
    expectClose(await bboxOf("SharedB"), bBefore);
  });

  it("keeps shape keys working after set_origin", async () => {
    await blenderPost("/object/create", { type: "CUBE", name: "WithKeys", size: 1 });
    await blenderPost("/shape_key/add", { objectName: "WithKeys", name: "Basis" });
    await blenderPost("/shape_key/add", { objectName: "WithKeys", name: "Deform" });
    const res = await blenderPost("/object/set_origin", {
      objectName: "WithKeys", mode: "point", point: [1, 0, 0],
    });
    expect(res.ok).toBe(true);
    const info = await blenderPost("/object/get_info", { objectName: "WithKeys" });
    expect(((info.data as Data).mesh as Data).shapeKeys).toEqual(
      expect.arrayContaining(["Basis", "Deform"]),
    );
  });

  it("reports evaluated change for origin-dependent modifiers (MIRROR)", async () => {
    await blenderPost("/object/create", { type: "CUBE", name: "Mirrored", size: 1, location: [1, 0, 0] });
    await blenderPost("/modifier/add", { objectName: "Mirrored", type: "MIRROR" });
    const res = await blenderPost("/object/set_origin", {
      objectName: "Mirrored", mode: "point", point: [0, 0, 0],
    });
    expect(res.ok).toBe(true);
    expect((res.data as Data).baseGeometryPreserved).toBe(true);
    expect((res.data as Data).evaluatedGeometryPreserved).toBe(false);
    expect((res.warnings as string[]).join(" ")).toContain("MIRROR");
  });

  it("rejects singular transforms with a structured error", async () => {
    await blenderPost("/object/create", { type: "CUBE", name: "Flat", size: 1, scale: [0, 1, 1] });
    const res = await blenderPost("/object/set_origin", {
      objectName: "Flat", mode: "point", point: [1, 1, 1],
    });
    expect(res.ok).toBe(false);
    expect(res.errorCode).toBe("INVALID_INPUT");
    expect(res.message).toContain("singular");
  });

  it("rejects non-finite points (raw NaN over the wire)", async () => {
    const res = await rawPost(
      "/object/set_origin",
      '{"objectName":"WithKeys","mode":"point","point":[NaN,0,0]}',
    );
    expect(res.ok).toBe(false);
    expect(res.errorCode).toBe("INVALID_INPUT");
  });
});

describe("parenting robustness (6.1)", () => {
  it("three-level chains preserve world transforms and follow the root", async () => {
    await blenderPost("/object/create", { type: "CUBE", name: "ChainA", size: 1, rotation: [0, 0, 0.4] });
    await blenderPost("/object/create", { type: "CUBE", name: "ChainB", size: 1, location: [1, 0, 0], scale: [1.5, 1.5, 1.5] });
    await blenderPost("/object/create", { type: "CUBE", name: "ChainC", size: 1, location: [2, 1, 0], rotation: [0.2, 0, 0] });
    const cBefore = await bboxOf("ChainC");
    expect((await blenderPost("/object/set_parent", { objectName: "ChainB", parentName: "ChainA" })).ok).toBe(true);
    expect((await blenderPost("/object/set_parent", { objectName: "ChainC", parentName: "ChainB" })).ok).toBe(true);
    expectClose(await bboxOf("ChainC"), cBefore);

    await blenderPost("/object/set_transform", { objectName: "ChainA", rotation: [0, 0, 1.5707963] });
    const cAfter = await bboxOf("ChainC");
    const moved = Math.abs(cAfter[0] - cBefore[0]) + Math.abs(cAfter[1] - cBefore[1]);
    expect(moved).toBeGreaterThan(0.5);

    // Clearing the middle link keeps the leaf's world transform.
    const cMid = await bboxOf("ChainC");
    expect((await blenderPost("/object/clear_parent", { objectName: "ChainC" })).ok).toBe(true);
    expectClose(await bboxOf("ChainC"), cMid);
  });

  it("rejects shear-inducing keep-world parenting without mutating", async () => {
    await blenderPost("/object/create", { type: "CUBE", name: "ShearP", size: 1, scale: [2, 1, 1] });
    await blenderPost("/object/create", { type: "CUBE", name: "ShearC", size: 1, location: [1, 1, 0], rotation: [0, 0, 0.7853981] });
    const res = await blenderPost("/object/set_parent", { objectName: "ShearC", parentName: "ShearP" });
    expect(res.ok).toBe(false);
    expect(res.errorCode).toBe("INVALID_INPUT");
    expect(res.message).toContain("shear");
    const info = await blenderPost("/object/get_info", { objectName: "ShearC" });
    expect((info.data as Data).parent).toBeNull();
  });

  it("rejects a singular parent with a structured error", async () => {
    await blenderPost("/object/create", { type: "CUBE", name: "SingP", size: 1, scale: [0, 1, 1] });
    await blenderPost("/object/create", { type: "CUBE", name: "SingC", size: 1, location: [1, 0, 0] });
    const res = await blenderPost("/object/set_parent", { objectName: "SingC", parentName: "SingP" });
    expect(res.ok).toBe(false);
    expect(res.message).toContain("singular");
  });

  it("rejects deep cycles", async () => {
    const res = await blenderPost("/object/set_parent", { objectName: "ChainA", parentName: "ChainB" });
    expect(res.ok).toBe(false);
    expect(res.errorCode).toBe("INVALID_INPUT");
  });
});

describe("mesh editing robustness (6.1)", () => {
  it("duplicate indices move a vertex once, not twice", async () => {
    await blenderPost("/object/create", { type: "PLANE", name: "DupPlane", size: 2 });
    const before = await blenderPost("/mesh/inspect", { objectName: "DupPlane" });
    const res = await blenderPost("/mesh/move_vertices", {
      objectName: "DupPlane", indices: [0, 0, 0], offset: [0, 0, 1],
    });
    expect(res.ok).toBe(true);
    expect((res.data as Data).moved).toBe(1);
    const after = await blenderPost("/mesh/inspect", { objectName: "DupPlane" });
    const dz = (after.data as Data).boundingBoxLocal.size[2] - (before.data as Data).boundingBoxLocal.size[2];
    expect(dz).toBeCloseTo(1, 4);
  });

  it("a failing move is atomic: nothing moves", async () => {
    const before = await bboxOf("DupPlane");
    const res = await blenderPost("/mesh/move_vertices", {
      objectName: "DupPlane", indices: [1, 9999], offset: [0, 0, 5],
    });
    expect(res.ok).toBe(false);
    expectClose(await bboxOf("DupPlane"), before);
  });

  it("dryRun predicts exactly and mutates nothing", async () => {
    const before = await blenderPost("/mesh/inspect", { objectName: "DupPlane" });
    const dry = await blenderPost("/mesh/move_vertices", {
      objectName: "DupPlane", indices: [1], offset: [0, 0, 2], dryRun: true,
    });
    expect(dry.ok).toBe(true);
    const mid = await blenderPost("/mesh/inspect", { objectName: "DupPlane" });
    expect(JSON.stringify((mid.data as Data).boundingBoxLocal)).toBe(
      JSON.stringify((before.data as Data).boundingBoxLocal),
    );
    const real = await blenderPost("/mesh/move_vertices", {
      objectName: "DupPlane", indices: [1], offset: [0, 0, 2],
    });
    expect(JSON.stringify((real.data as Data).boundingBoxAfter)).toBe(
      JSON.stringify((dry.data as Data).boundingBoxAfter),
    );
  });

  it("empty selections are a valid zero result", async () => {
    const res = await blenderPost("/mesh/select_vertices", {
      objectName: "DupPlane", mode: "bbox", min: [100, 100, 100], max: [101, 101, 101],
    });
    expect(res.ok).toBe(true);
    expect((res.data as Data).count).toBe(0);
  });

  it("rejects non-finite offsets (raw NaN over the wire)", async () => {
    const res = await rawPost(
      "/mesh/move_vertices",
      '{"objectName":"DupPlane","indices":[0],"offset":[0,0,NaN]}',
    );
    expect(res.ok).toBe(false);
    expect(res.errorCode).toBe("INVALID_INPUT");
  });
});

describe("profile audit and response sizes (6.1)", () => {
  const ADMIN_ONLY = [
    "exec_python", "exec_status", "batch", "server_shutdown", "server_handlers",
    "blender_launch", "blender_quit", "addon_restart", "generate_image_to_3d",
    "file_pack_all", "file_unpack_all", "file_append_data",
  ];

  async function toolNames(port: number, profile: string): Promise<string[]> {
    const token = readFileSync(process.env.BLENDER_AGENT_TOKEN_FILE ?? join(homedir(), ".blender-agent", "token"), "utf-8").trim();
    const proc: ChildProcess = spawn("node", [resolve(TOOLS_DIR(), "dist", "index.js")], {
      cwd: TOOLS_DIR(),
      env: {
        ...process.env,
        BLENDER_AGENT_MCP_TRANSPORT: "http",
        BLENDER_AGENT_MCP_HTTP_PORT: String(port),
        BLENDER_AGENT_TOOL_PROFILE: profile,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    try {
      const base = `http://127.0.0.1:${port}/mcp`;
      const headers = {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        Authorization: `Bearer ${token}`,
      };
      const deadline = Date.now() + 30_000;
      for (;;) {
        try {
          await fetch(base, { method: "GET" });
          break;
        } catch {
          if (Date.now() > deadline) throw new Error("server did not start");
          await new Promise((r) => setTimeout(r, 300));
        }
      }
      const init = await fetch(base, {
        method: "POST", headers,
        body: JSON.stringify({
          jsonrpc: "2.0", id: 1, method: "initialize",
          params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "t", version: "0" } },
        }),
      });
      const sid = init.headers.get("mcp-session-id") as string;
      const list = await fetch(base, {
        method: "POST", headers: { ...headers, "Mcp-Session-Id": sid },
        body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }),
      });
      const text = await list.text();
      const line = text.split("\n").find((l) => l.startsWith("data:"));
      const body = JSON.parse(line ? line.slice(5) : text) as Data;
      return ((body.result as Data)?.tools as Data[]).map((t) => t.name as string);
    } finally {
      proc.kill();
    }
  }

  function TOOLS_DIR(): string {
    return resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
  }

  it("no content profile exposes admin-only tools; phase 5/6 tools are classified", async () => {
    const profiles = ["essential", "modeling", "rendering", "animation", "rigging"];
    let port = (Number(process.env.BLENDER_PORT) + 13);
    for (const profile of profiles) {
      const names = await toolNames(port++, profile);
      for (const admin of ADMIN_ONLY) {
        expect(names, `${profile} must not expose ${admin}`).not.toContain(admin);
      }
    }
    const modeling = await toolNames(port++, "modeling");
    expect(modeling).toContain("mesh_inspect");
    expect(modeling).toContain("curve_create");
    expect(modeling).toContain("modifier_inspect");
    // object_* is a shared prefix: parenting/hierarchy ride every
    // content profile by design (audited in 6.1, kept deliberately).
    expect(modeling).toContain("object_hierarchy");
    expect(modeling).toContain("object_set_origin");
    expect(modeling).not.toContain("render_render_still");
    const rendering = await toolNames(port++, "rendering");
    expect(rendering).toContain("render_render_still");
    expect(rendering).not.toContain("mesh_inspect");
  }, 120_000);

  it("response sizes stay bounded for inspect and hierarchy", async () => {
    const insp = await blenderPost("/mesh/inspect", { objectName: "DupPlane" });
    expect(JSON.stringify(insp).length).toBeLessThan(4_000);

    // 40-object hierarchy
    for (let i = 0; i < 40; i++) {
      await blenderPost("/object/create", { type: "EMPTY", name: `SizeProbe${i}` });
    }
    const hier = await blenderPost("/object/hierarchy", {});
    const bytes = JSON.stringify(hier).length;
    expect(bytes).toBeLessThan(120_000);
    expect(bytes / 40).toBeLessThan(3_000); // per-object cost stays modest
  }, 120_000);
});
