/**
 * Phase 11 — long operations and color management.
 *
 * Two halves:
 * - Operation visibility: GET /server/operation is answered by the
 *   HTTP thread, so it responds WHILE a render occupies the main
 *   thread, naming the operation, its start and its budget.
 *   /server/status reports the effective timeout budgets.
 * - Color management: a read route with live enum discovery, and a
 *   hardened setter — unknown view transforms and looks are
 *   structured errors (the look used to be silently swallowed),
 *   validated before anything is applied.
 */
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { blenderGet, blenderPost, startBlender, stopBlender } from "../bootstrap.js";

type Data = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

let workDir = "";

beforeAll(async () => {
  await startBlender();
  workDir = mkdtempSync(join(tmpdir(), "blender-agent-phase11-"));
  await blenderPost("/file/new", {});
}, 180_000);

afterAll(async () => {
  await stopBlender();
  if (workDir && existsSync(workDir)) rmSync(workDir, { recursive: true, force: true });
});

describe("color management (Phase 11)", () => {
  it("reads the current state with live enum discovery", async () => {
    const res = await blenderPost("/render/get_color_management", {});
    expect(res.ok).toBe(true);
    const data = res.data as Data;
    expect(data.availableViewTransforms).toContain("AgX");
    expect(data.availableViewTransforms).toContain("Standard");
    expect(data.availableViewTransforms).toContain(data.viewTransform);
    expect((data.availableLooks as string[]).length).toBeGreaterThan(0);
    expect(typeof data.filmTransparent).toBe("boolean");
    expect(typeof data.engine).toBe("string");
  });

  it("rejects an unknown view transform, listing options, state untouched", async () => {
    const before = await blenderPost("/render/get_color_management", {});
    const res = await blenderPost("/render/set_view_transform", { viewTransform: "NoSuchTransform" });
    expect(res.ok).toBe(false);
    expect(res.errorCode).toBe("INVALID_INPUT");
    expect(res.message).toContain("AgX");
    const after = await blenderPost("/render/get_color_management", {});
    expect((after.data as Data).viewTransform).toBe((before.data as Data).viewTransform);
  });

  it("rejects an unknown look instead of silently swallowing it", async () => {
    const res = await blenderPost("/render/set_view_transform", { look: "No Such Look" });
    expect(res.ok).toBe(false);
    expect(res.errorCode).toBe("INVALID_INPUT");
  });

  it("applies a valid set and reads it back", async () => {
    const res = await blenderPost("/render/set_view_transform", {
      viewTransform: "Standard", exposure: 0.5, filmTransparent: true,
    });
    expect(res.ok).toBe(true);
    expect((res.data as Data).viewTransform).toBe("Standard");
    expect((res.data as Data).exposure).toBeCloseTo(0.5);
    expect((res.data as Data).filmTransparent).toBe(true);
    const check = await blenderPost("/render/get_color_management", {});
    expect((check.data as Data).viewTransform).toBe("Standard");
    expect((check.data as Data).filmTransparent).toBe(true);
  });
});

describe("operation visibility and timeout budgets (Phase 11)", () => {
  it("reports the default budgets on /server/status", async () => {
    const res = await blenderGet("/server/status");
    expect(res.ok).toBe(true);
    const timeouts = (res.data as Data).timeouts as Data;
    expect(timeouts.defaultSeconds).toBe(30);
    expect(timeouts.longSeconds).toBeNull();
  });

  it("is idle before, visible during, and cleared after a render", async () => {
    const idle = await blenderGet("/server/operation");
    expect((idle.data as Data).busy).toBe(false);

    await blenderPost("/render/set_engine", { engine: "CYCLES" });
    await blenderPost("/render/set_cycles_samples", { samples: 256 });
    await blenderPost("/render/set_resolution", { width: 128, height: 128 });
    const renderPromise = blenderPost("/render/render_still", {
      filepath: join(workDir, "op.png"),
    });
    let seen: Data | undefined;
    for (let i = 0; i < 150 && !seen; i++) {
      const poll = await blenderGet("/server/operation");
      const data = poll.data as Data;
      if (data.busy && (data.operation as Data).path === "/render/render_still") {
        seen = data.operation as Data;
      } else {
        await new Promise((r) => setTimeout(r, 200));
      }
    }
    expect(seen).toBeTruthy();
    expect(seen!.timeoutSeconds).toBe(300);
    expect(seen!.elapsedSeconds).toBeGreaterThan(0);

    const render = await renderPromise;
    expect(render.ok).toBe(true);

    let cleared = false;
    for (let i = 0; i < 50 && !cleared; i++) {
      const poll = await blenderGet("/server/operation");
      cleared = !(poll.data as Data).busy;
      if (!cleared) await new Promise((r) => setTimeout(r, 200));
    }
    expect(cleared).toBe(true);
  }, 120_000);
});
