import { defineConfig } from "vitest/config";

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
