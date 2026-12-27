import { defineConfig } from "vitest/config";

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const sandbox = mkdtempSync(join(tmpdir(), "blender-agent-test-"));
process.on("exit", () => rmSync(sandbox, { recursive: true, force: true }));
process.env.BLENDER_AGENT_TOKEN = "";
process.env.BLENDER_AGENT_TOKEN_FILE = join(sandbox, "token");
process.env.BLENDER_AGENT_ALLOW_EXEC_PYTHON = "0";
process.env.BLENDER_PORT ||= "21884";

export default defineConfig({
  test: {
    globals: false,
    testTimeout: 120_000,
    hookTimeout: 60_000,
    // Phase 14.1: the bridge's default 60s request timeout is shorter
    // than a first EEVEE render on software-GL hosts (shader
    // compilation alone can take ~2 minutes). 300s matches the
    // addon's own render budget; tests that render with EEVEE carry
    // matching per-test timeouts.
    env: { BLENDER_TIMEOUT_MS: "300000" },
    pool: "forks",
    poolOptions: {
      forks: {
        singleFork: true,
      },
    },
    include: ["test/**/*.test.ts"],
  },
});
