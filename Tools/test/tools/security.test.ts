/**
 * Phase 1 hardening — internal token auth, Origin/Host defence and the
 * file path guard, exercised against a real headless Blender.
 *
 * Positive paths go through the bridge (which attaches the token
 * automatically). Negative paths use raw fetch without/with wrong
 * credentials.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { blenderGet, blenderPost, startBlender, stopBlender } from "../bootstrap.js";
import { resolveBridgeToken } from "../../src/blender-bridge.js";
import { join } from "node:path";

const BASE = `http://127.0.0.1:${process.env.BLENDER_PORT ?? "9877"}`;

beforeAll(async () => {
  await startBlender();
}, 90_000);

afterAll(async () => {
  await stopBlender();
});

describe("internal token auth", () => {
  it("bridge requests (with token) succeed", async () => {
    const res = await blenderGet<{ execPythonAllowed: boolean; internalAuth: boolean }>(
      "/server/status",
    );
    expect(res.ok).toBe(true);
    expect(res.data?.internalAuth).toBe(true);
  });

  it("a token is resolvable by the bridge", () => {
    expect(resolveBridgeToken()).toBeTruthy();
  });

  it("requests without a token are rejected with 401 UNAUTHORIZED", async () => {
    const res = await fetch(`${BASE}/server/status`);
    expect(res.status).toBe(401);
    const body = (await res.json()) as { errorCode?: string };
    expect(body.errorCode).toBe("UNAUTHORIZED");
  });

  it("requests with a wrong token are rejected with 401", async () => {
    const res = await fetch(`${BASE}/server/status`, {
      headers: { Authorization: "Bearer definitely-not-the-token" },
    });
    expect(res.status).toBe(401);
  });

  it("browser-originated requests are rejected with 403 even with a token", async () => {
    const token = resolveBridgeToken();
    const res = await fetch(`${BASE}/server/status`, {
      headers: {
        Authorization: `Bearer ${token}`,
        Origin: "https://evil.example",
      },
    });
    expect(res.status).toBe(403);
    const body = (await res.json()) as { errorCode?: string };
    expect(body.errorCode).toBe("ORIGIN_FORBIDDEN");
  });
});

describe("exec permission consistency", () => {
  it("/server/status and /exec/status report the same effective permission", async () => {
    const status = await blenderGet<{ execPythonAllowed: boolean }>("/server/status");
    const exec = await blenderPost<{ execPythonAllowed: boolean }>("/exec/status", {});
    expect(status.ok).toBe(true);
    expect(exec.ok).toBe(true);
    expect(status.data?.execPythonAllowed).toBe(exec.data?.execPythonAllowed);
    // The harness does not enable exec_python.
    expect(status.data?.execPythonAllowed).toBe(false);
  });
});

describe("file path guard", () => {
  it("rejects render output outside the allowed roots", async () => {
    const res = await blenderPost("/render/render_still", {
      filepath: "C:\\etc\\blender-agent-should-not-write-here.png",
    });
    expect(res.ok).toBe(false);
    expect(res.errorCode).toBe("PATH_NOT_ALLOWED");
  });

  it("rejects render output directly in the home directory (tightened defaults)", async () => {
    const res = await blenderPost("/render/render_still", {
      filepath: join(process.env.USERPROFILE ?? "C:\\Users\\Public", "blender-agent-should-not-write-here.png"),
    });
    expect(res.ok).toBe(false);
    expect(res.errorCode).toBe("PATH_NOT_ALLOWED");
  });

  it("rejects animation output prefixes outside the allowed roots", async () => {
    const res = await blenderPost("/render/render_animation", {
      filepathPrefix: "C:\\etc\\blender-agent-anim_",
    });
    expect(res.ok).toBe(false);
    expect(res.errorCode).toBe("PATH_NOT_ALLOWED");
  });

  it("allows render output under the temp directory", async () => {
    const eng = await blenderPost("/render/set_engine", { engine: "CYCLES" });
    expect(eng.ok).toBe(true);
    await blenderPost("/render/set_resolution", { width: 64, height: 64 });
    await blenderPost("/render/set_cycles_samples", { samples: 4 });
    const out = await blenderPost("/render/render_still", {
      filepath: "/tmp/blender-agent-security-test.png",
    });
    expect(out.ok).toBe(true);
  });
});
