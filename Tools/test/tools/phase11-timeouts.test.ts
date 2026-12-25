/**
 * Phase 11 — timeout budgets are configurable via the environment.
 *
 * The addon reads BLENDER_AGENT_DEFAULT_TIMEOUT_S and
 * BLENDER_AGENT_LONG_TIMEOUT_S when its server starts; the test
 * harness spawns Blender with this process's environment, so the
 * overrides are set before startBlender and /server/status must
 * report them as the effective budgets. Kept in its own file so
 * the polluted environment never leaks into other suites.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { blenderGet, startBlender, stopBlender } from "../bootstrap.js";

type Data = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

beforeAll(async () => {
  process.env.BLENDER_AGENT_DEFAULT_TIMEOUT_S = "45";
  process.env.BLENDER_AGENT_LONG_TIMEOUT_S = "123";
  await startBlender();
}, 180_000);

afterAll(async () => {
  await stopBlender();
  delete process.env.BLENDER_AGENT_DEFAULT_TIMEOUT_S;
  delete process.env.BLENDER_AGENT_LONG_TIMEOUT_S;
});

describe("configurable timeout budgets (Phase 11)", () => {
  it("reports the environment overrides as effective", async () => {
    const res = await blenderGet("/server/status");
    expect(res.ok).toBe(true);
    const timeouts = (res.data as Data).timeouts as Data;
    expect(timeouts.defaultSeconds).toBe(45);
    expect(timeouts.longSeconds).toBe(123);
  });
});
