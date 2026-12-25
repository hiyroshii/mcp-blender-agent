# Changelog

All notable changes to this fork are documented here.
Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

Upstream: [PoBruno/mcp-blender-agent](https://github.com/PoBruno/mcp-blender-agent)
— this fork is based on upstream commit `a45012e` (2026-07-20).
The MIT license and upstream copyright are preserved.

## [Unreleased] — fork `develop`

### Added

- **Environment capability detection** — new `BlenderAgent/environment.py`
  probes the host once (background mode, EGL library presence, Cycles
  devices) and derives `eeveeSafe` / `viewportSafe` verdicts. Exposed as
  `GET /environment/capabilities` and the `environment_capabilities` MCP tool.
- **EEVEE render guard** — `render_render_still` and
  `render_render_animation` refuse to start an EEVEE render in an
  environment where EEVEE aborts the whole Blender process (background
  mode without EGL), returning the new structured error
  `EEVEE_UNSAFE_ENVIRONMENT` instead of killing the session. Cycles is
  never forced; the caller picks the engine explicitly.
- **Vision EEVEE fast-path block** — the shared `_set_fast_engine` helper
  (snapshot, contact sheet, turntable, render_action, silhouette_compare)
  applies the same guard when it resolves to EEVEE; passing
  `engine='CYCLES'` explicitly keeps working everywhere.
- **Configurable Cycles samples** — new `render_set_cycles_samples` tool
  (samples, denoising, adaptive sampling) and an optional `cyclesSamples`
  override on `render_render_still` / `render_render_animation`. Cycles'
  4096-sample default made CPU previews take ~27 s for a 240×360 still;
  previews now run at 16–64 samples without `exec_python`.
- **Import normalization** — new `import_normalize` tool canonicalizes a
  raw imported mesh in place: bakes the object transform into the mesh,
  rotates the long axis to Z-up (up end detected from the cross-section
  profile), scales uniformly to a target height in meters, centers on
  X/Y, rests on z=0, optionally smooths normals.
- **Cycles visual inspection** — new `vision_render_preview` tool renders
  one framed preview PNG with Cycles at low samples and restores all
  scene settings afterwards. It never touches the viewport or EEVEE, so
  visual feedback works on headless hosts without GPU/EGL.
- **Tests** — `Tools/test/tools/environment-safety.test.ts` covers the
  capability snapshot, both guards (branching on the reported
  capabilities, so the suite also passes on GUI workstations), the
  Cycles samples control, the Cycles preview, and import normalization.

### Fixed (pre-review pass)

- **Reload collision** — the capabilities route originally lived at
  `GET /server/environment`; `/server/reload` preserves every `/server/*`
  route as a builtin, so re-registering it from a handler module failed
  with a duplicate-registration error and the reload reported failure.
  The route moved to `GET /environment/capabilities` (the `/server/*`
  namespace belongs to `server.py`'s own builtins).
- **`/batch` lost on reload (pre-existing upstream bug)** — the reload
  snapshot preserved only `/server/*` paths, but `/batch` is registered
  by `server.py` outside that namespace and vanished on every reload.
  The snapshot now preserves any route registered by the server module.
- **Vacuous reload test** — `composite-pipeline`'s handler-count check
  fetched the before-count with POST against a GET-only route and
  guarded the assertion with `if (before.ok)`, so it never ran. It now
  GETs the count and compares unconditionally; the stricter test is what
  exposed the two defects above.

### Unchanged by design

- No behavior change on GUI workstations with a GPU: every guard keys off
  the detected capabilities, not off a global mode.
- `exec_python` remains disabled by default (ADR-008).
- No gateway, multi-agent management or multi-instance support.
