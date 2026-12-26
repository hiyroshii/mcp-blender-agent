/**
 * Fork additions — environment capability detection and the safety rules
 * built on it. These tests branch on the reported capabilities so they
 * pass both on a headless CI host without EGL (where EEVEE must be
 * refused) and on a GUI workstation (where it must keep working).
 */
import { existsSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { blenderGet, blenderPost, startBlender, stopBlender } from "../bootstrap.js";

interface Capabilities {
  background: boolean;
  eglAvailable: boolean;
  eeveeSafe: boolean;
  viewportSafe: boolean;
  gpuComputeAvailable: boolean;
}

let caps: Capabilities;

describe("environment capabilities + render safety (fork)", () => {
  beforeAll(async () => {
    await startBlender();
    const res = await blenderGet<Capabilities>("/environment/capabilities");
    expect(res.ok).toBe(true);
    caps = res.data as Capabilities;
  }, 90_000);

  afterAll(async () => {
    await stopBlender();
  });

  it("reports a consistent capability snapshot", () => {
    expect(typeof caps.background).toBe("boolean");
    expect(typeof caps.eglAvailable).toBe("boolean");
    expect(typeof caps.displayAvailable).toBe("boolean");
    // The verdicts must follow from the raw probes. Phase 14.1:
    // eeveeSafe keys on a live display (the verified GLX route) —
    // EGL presence alone proved insufficient (Blender 5.3.1 fails
    // with EGL_BAD_MATCH on Mesa surfaceless despite libEGL).
    expect(caps.eeveeSafe).toBe(!caps.background || caps.displayAvailable);
    expect(caps.viewportSafe).toBe(!caps.background);
  });

  it("render_still refuses EEVEE exactly when EEVEE is unsafe", async () => {
    // A fresh scene defaults to EEVEE on Blender 4.2.
    const out = join(tmpdir(), "fork-guard-test.png");
    const res = await blenderPost("/render/render_still", { filepath: out });
    if (!caps.eeveeSafe) {
      expect(res.ok).toBe(false);
      expect(res.errorCode).toBe("EEVEE_UNSAFE_ENVIRONMENT");
    } else {
      expect(res.ok).toBe(true);
    }
    // Phase 14.1: when EEVEE is safe the success branch performs a
    // real default-resolution render; on software-GL hosts the
    // first render pays minutes of shader compilation.
  }, 300_000);

  it("vision_snapshot is blocked on the EEVEE path exactly when unsafe", async () => {
    const out = join(tmpdir(), "fork-snapshot-test.png");
    const res = await blenderPost("/vision/snapshot", { outputPath: out });
    if (!caps.eeveeSafe) {
      expect(res.ok).toBe(false);
      expect(res.errorCode).toBe("EEVEE_UNSAFE_ENVIRONMENT");
    } else {
      expect(res.ok).toBe(true);
    }
  });

  it("sets Cycles samples and renders a fast Cycles still", async () => {
    const set = await blenderPost<{ samples: number }>("/render/set_cycles_samples", {
      samples: 16,
    });
    expect(set.ok).toBe(true);
    expect(set.data?.samples).toBe(16);

    await blenderPost("/render/set_engine", { engine: "CYCLES" });
    await blenderPost("/render/set_resolution", { width: 64, height: 64 });
    const out = join(tmpdir(), "fork-cycles-test.png");
    const res = await blenderPost("/render/render_still", { filepath: out });
    expect(res.ok).toBe(true);
    expect(existsSync(out)).toBe(true);
  }, 120_000);

  it("vision_render_preview produces a Cycles preview in any environment", async () => {
    const out = join(tmpdir(), "fork-preview-test.png");
    const res = await blenderPost<{ mode: string }>("/vision/render_preview", {
      outputPath: out,
      resolution: 64,
      samples: 8,
    });
    expect(res.ok).toBe(true);
    expect(res.data?.mode).toBe("cycles_render");
    expect(existsSync(out)).toBe(true);
  }, 120_000);

  it("import_normalize canonicalizes a Y-up OBJ to Z-up meters", async () => {
    // Minimal box: 1 wide (X), 2 tall (Y), 0.5 deep (Z) — Y-up like MakeHuman.
    const objPath = join(tmpdir(), "fork-yup-box.obj");
    const verts = [
      [0, 0, 0], [1, 0, 0], [1, 2, 0], [0, 2, 0],
      [0, 0, 0.5], [1, 0, 0.5], [1, 2, 0.5], [0, 2, 0.5],
    ];
    const faces = [
      [1, 2, 3, 4], [5, 8, 7, 6], [1, 5, 6, 2],
      [2, 6, 7, 3], [3, 7, 8, 4], [4, 8, 5, 1],
    ];
    const text =
      verts.map((v) => `v ${v[0]} ${v[1]} ${v[2]}`).join("\n") +
      "\n" +
      faces.map((f) => `f ${f.join(" ")}`).join("\n") +
      "\n";
    writeFileSync(objPath, text);

    const imp = await blenderPost<{ importedObjects: string[] }>("/import/obj", {
      filepath: objPath,
    });
    expect(imp.ok).toBe(true);
    const name = (imp.data?.importedObjects ?? [])[0];
    expect(name).toBeTruthy();

    const norm = await blenderPost<{ dimensionsAfter: number[]; scaleApplied: number }>(
      "/import/normalize",
      { objectName: name, targetHeight: 2.0 },
    );
    expect(norm.ok).toBe(true);
    const dims = norm.data?.dimensionsAfter ?? [];
    // Height is on Z now and equals the target; the old Y extent (2.0)
    // became Z, and the old depth (0.5) is one of the horizontal axes.
    expect(dims[2]).toBeCloseTo(2.0, 3);
    expect(Math.min(dims[0], dims[1])).toBeCloseTo(0.5, 3);
    expect(Math.max(dims[0], dims[1])).toBeCloseTo(1.0, 3);
  });
});
