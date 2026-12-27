# Changelog

All notable changes to this fork are documented here.
Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

Upstream: [PoBruno/mcp-blender-agent](https://github.com/PoBruno/mcp-blender-agent)
— this fork is based on upstream commit `a45012e` (2026-07-20).
The MIT license and upstream copyright are preserved.

## [Unreleased] — fork `develop`

### Changed - F18.8.2

- Run the TypeScript build and add-on packaging on Node 24 in CI.
- Require npm ci to succeed so a lockfile mismatch fails the build.

### Changed - F16.1 through F18 Windows validation

- Update Vitest, Vite and Node typings. Run test files serially to avoid shared bridge port conflicts.
- On Node 24 and Blender 5.3, 325 tests passed and one was skipped. npm audit reported zero findings.
- Validate a parallel Windows installation and two separate stdio modeling clients with 124 tools each.
- Gemini Web bridge tests cover read-only access, session restoration, refresh rotation and revocation. Host configuration and credentials are external to this repository.

### Added - F16 packaged add-on validation

- Package the Windows add-on with tar.exe, excluding Python caches.
- Verify ZIP contents, MCP tool discovery, object creation and rendering in a disposable Blender process.

### Fixed - F15.4 Windows dependency and test isolation

- Update MCP SDK and Zod integration, including record schemas and launch arguments.
- Start integration tests with factory settings, a temporary token and separate ports.
- Reject an existing bridge and check the loaded add-on path before serving.

### Fixed — F15.2 Windows validation

- `file_append_data` tracks append provenance across datablocks loaded
  directly and as dependencies. Same-name local data from a different
  source is rejected before loading, avoiding Blender's silent `.001`
  rename and partial scene mutation. Regression coverage includes linked
  mesh data, parent/child objects, materials, shape keys, armatures,
  collections, source-specific retries and homonym collisions.
- `shader_node_inspect` resolves the `Principled BSDF` alias by node type,
  matching the existing connect/set paths when Blender changes its node name.
- The raw NaN regression requests follow the suite's private Blender port;
  they no longer target a user's operational instance on 9877.
- Windows suite baseline on Blender 5.3: 315 passed / 10 failed / 1 skipped.
  Two NaN timeouts and the Principled alias failure passed in targeted reruns
  after fixes (33/33 across the affected integration files). Seven render/vision
  failures require a display for Eevee; the silhouette assertion follows from
  its blocked reference render. Isolated Eevee, Cycles CPU and Cycles HIP
  renders completed at all requested resolutions; this scene was faster on
  CPU than HIP in Cycles. Full timings and classifications are in
  `F15_2_WINDOWS.md` and the two raw benchmark JSON files.

### Documentation — Phase 15: final maintenance report (program complete)

- **`RELATORIO_MANUTENCAO.md`** at the repository root: the
  consolidated record of the 16-stage maintenance program —
  objectives and method, before/after summary, per-phase
  deliveries, test evolution, residual limitations and risks,
  recommendations, and a 25-row traceability matrix linking
  every observation to its root cause, fix, regression test,
  commits and status. The headless append/link limitation
  (`bpy.data.libraries.load`) is registered there as a standing
  constraint for the studio's future asset library.
- **README** refreshed to match the shipped behavior: supported
  versions (4.2.9 floor, 5.3.1 production), corrected tool
  counts, and a "Fork maintenance additions" section covering
  the security baseline, native image return, configurable
  timeouts and operation status, color management, glTF
  presets/validation, and troubleshooting (including the
  EEVEE/headless routes).
- Final full-suite execution on Blender 5.3.1 (production):
  **324 passed / 0 failed / 2 skipped (326)** — the program
  closes with the suite green on both supported versions.

### Fixed — Phase 14.1: known-pending resolution (suite fully green)

- **Background-mode segfault (mesh-edit trio on 4.2.9) fixed at
  the root.** `with_3dview_context` handed transform-family
  operators a `temp_override` built from the background window's
  VIEW_3D area, whose region has no valid runtime view data in
  headless mode: `extrude_region_move` segfaulted Blender 4.2.9
  (5.3.1 tolerated it). In background mode the helper now uses
  the minimal scene/view_layer override; the GUI path is
  unchanged. Mesh-edit: 9/9 on both versions.
- **EEVEE capability verdict corrected.** Library presence is
  not capability: with libEGL installed, 4.2.9 renders EEVEE
  headless but 5.3.1's EGL context fails with EGL_BAD_MATCH on
  Mesa surfaceless. `eeveeSafe` in background mode now keys on a
  live display (the GLX route verified on both versions, e.g.
  under Xvfb); `eglAvailable` remains informational and
  `displayAvailable` is reported alongside. Guard messages
  updated to match.
- **Test harness:** Blender launches under `xvfb-run` when no
  display is present and Xvfb is available; the bridge request
  timeout for tests rises to 300 s (matching the addon's render
  budget) and the EEVEE-rendering tests carry matching per-test
  timeouts — first-render shader compilation on software GL
  takes minutes. No assertion was weakened anywhere.
- **Test corrections:** the image-to-3D test now writes its
  reference PNG (it previously failed on input validation
  before reaching the BACKEND_NOT_CONFIGURED behavior it pins);
  the file-append skip carries its verified justification
  (`bpy.data.libraries.load` kills the headless process on both
  versions — an upstream Blender issue).
- **Result: the full suite is green on both supported
  versions for the first time** — 324 passed / 0 failed /
  2 skipped (326) on 4.2.9 and on 5.3.1 (the 5.3.1 full run
  showed one 120 s test timeout in the guard test, fixed by
  the timeout above and re-verified 6/6). The 2 skips are the
  justified placeholders documented in the phase report.

### Added — Phase 14: battery regression scenarios with metrics

- **`battery-regression.test.ts`** turns the three artistic
  batteries into compact automated scenarios — not recreations
  of the scenes, but the smallest constructions walking the same
  tool paths: the flask's corrected primitives + transmission
  glass (4.1), the hat's WAVE/BEND/SUBSURF stack + Sheen Tint
  velvet (4.2), and the grimoire's one-call pivot hinge,
  datablock keyframes and animated GLB export (4.3). Every spot
  where a battery hit a defect that a later phase fixed is
  asserted on the path (TORUS creation, BEND parametrization,
  light-energy keyframes, animations surviving export).
- **Per-scenario metrics** (calls, distinct routes, failures,
  renders, wall time; exec uses and manual corrections are zero
  by construction) written as JSON for mechanical comparison
  across versions and environments. The contrast with the
  original batteries is the maintenance's balance sheet: the
  grimoire flow took 719 calls by hand; the regression scenario
  walks it in 17, with zero failures, on both Blender versions.
  Suite: 316/8/2 on Blender 5.3.1, 313/11/2 on 4.2.9 (326) —
  the remaining failures are the known environment set on both.

### Changed — Phase 13: hybrid Python mode, separated and double-locked

- **New `hybrid` tool profile** (37 tools): the essential typed
  set PLUS `exec_python`/`exec_status` — and nothing else. The
  exec tools are exposed ONLY there now: **removed from
  `complete` and `administrator`**, where they previously rode
  as admin-only tools. Selecting the hybrid profile prints a
  startup warning that states plainly what the mode is.
- **Double opt-in.** The profile is only the first lock: the
  addon must ALSO be started with
  `BLENDER_AGENT_ALLOW_EXEC_PYTHON=1`, or every exec call is
  refused with `EXEC_PYTHON_DISABLED`. Either lock alone does
  nothing (both directions are test-pinned).
- **Audit trail.** Every execution is logged in the addon with
  the code's SHA-256 and byte size (never the code itself) and
  the same fingerprint is returned in the response; rejected
  attempts are logged too.
- **Honest framing.** The tool description and a new README
  section ("Hybrid Python mode") state that raw Python is not a
  typed tool and not equivalent to one — no validation, no undo
  discipline, no path guard, no sandbox — and that the typed
  tools remain the recommended path. The token authentication
  and every typed-tool protection are unchanged.
  Suite: 313/8/2 on Blender 5.3.1, 310/11/2 on 4.2.9 (323) —
  the remaining failures are the known environment set on both.

### Added — Phase 12: glTF audit, presets, validation, reimport

- **Root cause found and fixed.** Battery 4.3's grimoire GLB
  really contains zero animations (verified by parsing the
  original file: 36 nodes, 36 meshes, 5 materials, no
  `animations` key) — the export handler defaulted
  `exportAnimations` to False while the exporter itself defaults
  to True. The handler now defaults to exporting animations, and
  the same scene re-exported with the animated preset yields 24
  animations / 24 channels.
- **Export presets** on `export_gltf`: `static`, `articulated`,
  `rigged_character`, `animated`, `pbr_baked` — explicit
  exporter-parameter bundles (all exclude cameras and lights);
  explicit parameters override them, and everything is validated
  against the running exporter's real parameter set.
  `exportAnimationMode`, `exportSkins` and `exportMorph` are now
  exposed; unknown presets/modes are structured errors.
- **Every export self-validates**: the response carries the
  structural report of the produced file, with expectation
  warnings when what was asked for is not what landed.
- **`export_validate_gltf`** — standalone structural validation
  of a .glb/.gltf: counts (nodes, meshes, primitives, triangles,
  materials, textures, images, animations, channels, skins,
  joints, morph targets), hierarchy depth, reference integrity,
  missing external resources, expectation warnings. Optional
  `reimport` loads the file into a throwaway scene, compares
  what Blender recovers against the file's declarations, and
  removes every trace, preserving the working scene.
  Suite: 308/8/2 on Blender 5.3.1, 305/11/2 on 4.2.9 (318) —
  the remaining failures are the known environment set on both.

### Added — Phase 11: long operations and color management

- **Configurable handler timeouts.** The main-thread budgets
  were hardcoded per route (30 s default; 300/900 s for heavy
  routes). Two environment knobs now retune them without code
  edits: `BLENDER_AGENT_DEFAULT_TIMEOUT_S` (default budget) and
  `BLENDER_AGENT_LONG_TIMEOUT_S` (budget for every route declared
  heavy). Invalid values are ignored with a warning. The
  effective budgets are reported on `/server/status` as
  `timeouts`. A timeout still abandons the WAIT, not the
  operation — a blocking bpy call cannot be cancelled from
  another thread — and the 504 message now says exactly that.
- **`GET /server/operation`** — what is running on the main
  thread (method, path, start, elapsed, budget), answered by the
  HTTP thread so it responds WHILE a long render occupies the
  main thread instead of queueing behind it.
- **`render_get_color_management`** — current display device,
  view transform, look, exposure, gamma, film transparency and
  engine, plus the view transforms and looks this Blender
  actually accepts. Those enums are dynamic (OCIO): the static
  RNA items carry only a placeholder, so discovery
  trial-assigns candidates on a throwaway scene and keeps what
  the running Blender accepts — look validity depends on the
  active view transform, and is discovered per transform.
- **`render_set_view_transform` hardened** — view transform and
  look are validated against the discovered sets BEFORE anything
  is applied, with the valid options listed on error (an unknown
  look used to be silently swallowed); exposure/gamma must be
  finite numbers; optional `filmTransparent` joins the setter.
  Suite: 301/8/2 on Blender 5.3.1, 298/11/2 on 4.2.9 (311) —
  the remaining failures are the known environment set on both.

### Fixed — Phase 10: Blender 5.x compatibility (layered actions)

- **`animation_inspect` works on Blender 4.4+.** The route read
  the legacy `action.fcurves`, which no longer exists on the
  layered action system (layers → strips → channel bags), so the
  call errored on Blender 5.3.1. Fcurve traversal now detects the
  API by capability: channel bags on layered actions, the legacy
  collection on 4.2, with a legacy fallback when a layered action
  yields nothing. Per-owner counts and spans are slot-aware — an
  owner reports only the channel bag bound to its `action_slot`.
  The response contract (field names and shapes) is unchanged.
- **Regression tests** (`phase10.test.ts`) assert exact fcurve
  counts and keyframe spans for an object, a light datablock and
  a material node tree, and run unchanged on both action systems.
  Suite validated on Blender 4.2.9 (the compatibility floor) and
  5.3.1 (the production default): the Phase 9/10 tests pass on
  both, and the three mesh-edit failures seen on 4.2.9 do not
  occur on 5.3.1.

### Added — Phase 9: frame control, datablock keyframes, animation inspection

Closes battery 4.3's three animation gaps:

- **`scene_set_frame`** — sets the current frame (evaluating the
  scene) and optionally reports evaluated world bounding boxes at
  that frame: arbitrary-frame inspection of articulated assemblies
  without the one-frame-render workaround.
- **`keyframe_datablock`** — keyframes properties on non-object
  datablocks (light energy, camera data, material/world props) with
  the data path resolved and validated BEFORE keying.
- **`keyframe_material_node_input`** — keyframes shader node inputs
  (e.g. Emission Strength), routing to the node tree's own
  animation data, which is where Blender puts those keys (probed on
  4.2); the result names the tree action.
- **`animation_inspect`** — scene-level map: frame state, every
  animated owner (objects, object data, material node trees) with
  action/fcurve count/keyframe span/NLA, and every action in the
  file. The `animation_` prefix joined the animation profile.
- Covered by `Tools/test/tools/phase9.test.ts` (5 tests): the
  hinged cover evaluated mid-swing at frame 15, light-energy keys,
  node-input keys, and the full scene map.

### Added — Phase 8: rigging weights and deformation validation

Closes the battery-4.2 gap (parenting to an armature created the
modifier but no weights, and nothing could read weights back):

- **`vertex_group_inspect_weights`** — per-group stats plus a global
  audit: unweighted vertices, zero-weight-only vertices,
  unnormalized sums with max deviation, orphan groups (no matching
  deform bone) and bones without groups. Read-only.
- **`vertex_group_set_weights`** — batch entries
  {vertexIndex, groupName, weight} with REPLACE/ADD/SUBTRACT; all
  entries validated before any application; application grouped by
  (group, weight) for speed.
- **`vertex_group_normalize_all`** — normalization with the audit
  count before/after.
- **`vertex_group_transfer_weights`** — nearest-vertex transfer
  between meshes via KDTree (deterministic, operator-free,
  headless-safe), for imported meshes and existing rigs.
- **`armature_validate_deformation`** — poses bones and reads the
  EVALUATED mesh: displacement stats, vertices weighted ≥ 0.5 that
  did not move (disconnected influence), excessive displacement,
  NaNs. The original pose is always restored.
- Semantics worth knowing (pinned by tests): `vg.add` REPLACE sets
  the weight in that group only — other memberships persist, so
  overlapping assignments stack until normalized.
- Covered by `Tools/test/tools/phase8.test.ts` (8 tests) on a real
  two-bone limb, including detection of influence disconnected by
  pointing validation at the wrong armature.

### Added — Phase 7: advanced materials — discovery, batch edits, textures, validated baking

- **`shader_node_inspect`** — dynamic discovery of every socket
  (name, type, default value, link state) and every settable node
  property with its enum options, read from the running Blender.
  Socket names are never assumed again (the battery-4.2 "Sheen Tint"
  lesson). One serialization trap found by tests: the node UI
  `color` property reports RNA type FLOAT but holds a mathutils
  Color — now serialized as floats like any short numeric sequence.
- **`material_inspect`** — users count (with a shared-material
  warning), shading settings, node list and Principled inputs.
- **`material_set_principled_inputs`** — set ANY Principled socket
  by exact name in one call (transmission, coat, sheen, ...). All
  names and value shapes are validated against the live node before
  applying; an unknown socket rejects the whole batch with the
  available-name list. Also added to the essential profile via
  `material_inspect`.
- **`image_list` / `image_inspect` / `image_set_colorspace`** —
  texture inventory and colorspace management (data maps must be
  Non-Color; a wrong colorspace is a silent quality bug).
- **`bake_validate`** — preflight that reports mesh/UV/material/
  active-image checks separately, and **`bake_run` `verify`** —
  sampled before/after pixel statistics proving the target image
  actually changed, with a warning when it did not.
- Covered by `Tools/test/tools/phase7.test.ts` (9 tests), including
  a real EMIT bake whose verification reports the image change.

### Fixed — Phase 6.1: robustness of the Phase 5/6 features

Findings were confirmed with isolated probes before any fix; the
full report is in the maintenance workspace
(`RELATORIO-FASE-6.1.md`). Numeric tolerance: 1e-4.

- **Shear-safe parenting** — `object_set_parent` with
  keepWorldTransform now simulates and verifies the result before
  mutating: combinations that induce shear (non-uniform parent scale
  + rotated child, world error up to 0.435 in probes) are rejected
  with a clear `INVALID_INPUT` instead of silently moving the object.
- **Singular-transform guards** — zero-scale (singular) matrices in
  `object_set_origin` and parenting return structured errors instead
  of leaking raw mathutils `ValueError`s.
- **Shared-data guard** — `object_set_origin`/`object_align_origins`
  reject objects whose datablock has other users; moving the origin
  no longer drags the other objects' geometry along.
- **Base vs evaluated honesty** — `object_set_origin` reports
  `baseGeometryPreserved` and `evaluatedGeometryPreserved` (plus a
  warning) so origin-dependent modifiers such as MIRROR, whose
  evaluated result legitimately changes, are visible to the caller.
  Base bounds are measured from real vertices (Object.bound_box
  reports the mirrored extent when a MIRROR is present).
- **Finite-value validation** — origin/pivot points, vertex offsets,
  selection centers/radii/directions reject NaN/Infinity/booleans.
- **Mesh-move hardening** — duplicate indices are de-duplicated and
  all validation runs before any vertex moves (atomic rejection).
- Verified unaffected and left alone: rotated/non-uniform/
  negative-scale origins, shape keys, three-level hierarchies,
  benign parenting (0.0 world error). Profile audit: no admin tool
  leaks into any content profile; inspect/hierarchy response sizes
  measured and found bounded (no compact mode warranted).

### Added — Phase 6: parenting, origins/pivots, hierarchy

- **`object_set_parent` / `object_clear_parent`** — parenting that
  keeps the world transform by default, with cycle rejection. The
  keep-world math sets `matrix_parent_inverse` to identity and the
  basis to `P^-1 · W`; the commonly circulated `mpi = P^-1 · W`
  recipe applies the basis twice and moves the object (verified
  empirically against Blender 4.2 and documented in the handler).
- **`object_set_origin`** — moves an object's origin to an explicit
  world point, the world origin, its bounds center or its geometry
  center, via the matrix identity `v' = M'^-1 · M · v`, so geometry
  stays exactly in place. This replaces the ~92-call manual "pivot
  dance" the grimoire battery needed per cover assembly. Parented
  objects raise a clear error (clear the parent first).
- **`object_create_pivot`** — an EMPTY at a world point with objects
  parented to it in one call: the hinge pattern for covers/doors.
- **`object_align_origins`** — many origins onto one shared pivot.
- **`object_hierarchy`** — read-only tree with local transforms and
  world origins for validating chains before animating.
- Covered by `Tools/test/tools/phase6.test.ts` (9 tests), including
  the full hinge scenario: origin on the hinge, geometry unmoved,
  rotation swinging around the hinge, pivot-following children.

### Added — Phase 5: primitives, mesh inspection/editing, curves & text, modifier inspection

- **Primitive parametrization fixed** — `object_create` no longer
  passes `scale` to the primitive operators (the cause of the
  long-standing TORUS failure: `primitive_torus_add` rejects it); the
  scale is applied to the created object instead, uniformly for all
  types. CYLINDER and CONE accept a real `depth` (both were stuck at
  the operator default 2.0), CONE accepts `radius2`, TORUS accepts
  `minorRadius`.
- **`mesh_inspect`** — read-only topology report: counts, face-type
  histogram, non-manifold/wire edges, degenerate faces, loose parts,
  closedness, signed volume, flipped-normal hint, world/local bounds.
- **`mesh_select_vertices`** — vertex indices by bbox, height,
  radius or vertex-normal criteria (local/world), read-only, with a
  capped, truncation-flagged index list.
- **`mesh_move_vertices`** — moves explicit indices by an offset with
  type/range/count validation and a bounds-reporting dry run. This
  (with select) is the controlled vertex-editing path whose absence
  the 4.x batteries documented.
- **`curve_create` / `text_create` / `object_convert_to_mesh`** —
  POLY/BEZIER curves and FONT text objects built as datablocks (no
  operators), plus a depsgraph evaluated conversion to mesh that
  works headless. Text inscriptions are no longer impossible.
- **`modifier_inspect`** — full stack with scalar properties per
  modifier plus depsgraph-evaluated mesh counts and dimensions.
- Covered by `Tools/test/tools/phase5.test.ts` (11 tests).

### Added — Phase 4: tool profiles and batch operations

- **Tool profiles** (`BLENDER_AGENT_TOOL_PROFILE`, default
  `complete`): `essential` (34 tools), `modeling` (107), `rendering`
  (84), `animation` (71), `rigging` (85), `administrator` (223, like
  complete). Filtering is central in `registerTools` via the new
  `Tools/src/profiles.ts` (prefix categories + explicit dual-category
  and admin-only sets). Admin-only tools (lifecycle, `exec_python`,
  generic `batch`, external generation) are never exposed outside
  complete/administrator; unknown profile names abort startup with
  the valid list. The server logs profile + exposed count at startup.
- **Batch operations** — new tools `object_create_many`,
  `material_assign_many` and `transform_set_many`, reusing the
  single-operation addon routes with per-item results, a configurable
  aggregate cap (`BLENDER_AGENT_MAX_BATCH_ITEMS`, default 100),
  `continueOnError` semantics and `dryRun` validation on all three.
  Assign/set are idempotent by construction; creates are documented
  as non-idempotent (Blender name suffixing), with dry-run collision
  detection. Named `transform_set_many` rather than the suggested
  `transform_apply_many` because it SETS absolute transforms —
  baking into mesh data remains `object_apply_transform`.
- Covered by `Tools/test/tools/batch-profiles.test.ts` (7 tests:
  batch success/partial-failure/dry-run/idempotency, essential and
  modeling listings, unknown-profile startup abort).

### Added — Phase 3: Streamable HTTP transport (opt-in)

- **Streamable HTTP transport, disabled by default** — stdio remains
  the default. Setting `BLENDER_AGENT_MCP_TRANSPORT=http` serves the
  MCP protocol at `http://127.0.0.1:9878/mcp`
  (`BLENDER_AGENT_MCP_HTTP_PORT` to change the port) with stateful
  sessions per the MCP specification.
- **Same security posture as the addon bridge**: mandatory bearer
  auth with the shared internal token (fails closed when no token can
  be resolved), `Origin` rejection + loopback-only `Host` validation
  (DNS-rebinding defence), request body cap and a per-address rate
  limit (`BLENDER_AGENT_MCP_HTTP_RATE_PER_MIN`, default 120/min).
  Non-loopback binds are refused at startup — remote access belongs
  behind a separate authenticated tunnel, never this endpoint.
- Documented in the README ("Transports"); covered by
  `Tools/test/tools/http-transport.test.ts` (401 without token, 403
  with a browser Origin, 404 for unknown sessions, and a full
  initialize → tools/list → tools/call round-trip).

### Added — Phase 2: native image return (branch `feature/mcp-hardening-and-evolution`)

- **Native MCP image content** — image-producing tools can now return
  the produced image as a native MCP `image` content block, in
  addition to saving it to disk exactly as before:
  `vision_render_preview`, `vision_snapshot` and `vision_contact_sheet`
  return the image **by default**; `render_render_still` only when
  asked. New opt-in/out parameter on all four: `returnImage`
  (`false` restores the classic text-only result). The base64 payload
  is never duplicated inside the JSON text block.
- **Size cap** — images larger than `BLENDER_AGENT_MAX_IMAGE_BYTES`
  (default 2 MB) are omitted with an explanatory warning instead of
  failing the call; unreadable files degrade the same way. Modes map
  to the existing controls: quick diagnostics = preview at low
  resolution/samples; artistic evaluation = preview/contact sheet at
  working resolution; final render = `render_render_still` (text-only
  unless `returnImage: true`).
- Validated end-to-end with a real MCP client over stdio (new
  `Tools/test/tools/image-return.test.ts`) and with the Antigravity
  agent, which received the native image and described the rendered
  asset's materials and ornaments accurately.

### Fixed — Phase 1 review follow-ups

- **Default allowed roots tightened**: the file path guard's defaults
  are now the dedicated `~/.blender-agent/workspace` plus the system
  temp dir — the whole home directory is no longer a default root.
  Grant project directories via `BLENDER_AGENT_ALLOWED_DIRS`.
- **Path-guard coverage completed** after auditing every handler:
  `filepathPrefix`, `outputPath`, `outputDir`, `outputDirectory`,
  `imagePath` and the PBR texture slots (`baseColor`, `normal`,
  `metallic`, `roughness` in `material_create_pbr_from_textures`) are
  now guarded; only absolute-path-looking strings are validated, so
  non-file uses of those keys are unaffected.

### Added — Phase 1 hardening (branch `feature/mcp-hardening-and-evolution`)

- **Internal bridge authentication (mandatory)** — new
  `BlenderAgent/security.py`: the Node bridge and the addon share a
  token resolved identically on both sides (env `BLENDER_AGENT_TOKEN`,
  else a token file at `BLENDER_AGENT_TOKEN_FILE` or
  `~/.blender-agent/token`, created by the addon with 0600
  permissions). Requests without a valid `Authorization: Bearer`
  token get `401 UNAUTHORIZED`; the token is never logged.
- **Origin/Host defence** — requests carrying an `Origin` header are
  rejected (`403 ORIGIN_FORBIDDEN`) and the `Host` header must be a
  loopback address (`403 HOST_FORBIDDEN`), closing the DNS-rebinding /
  drive-by-browser path to the local bridge. The server still binds
  127.0.0.1 only.
- **Request body cap** — `BLENDER_AGENT_MAX_BODY_BYTES`
  (default 8 MiB) → `413 PAYLOAD_TOO_LARGE`.
- **Central file path guard** — absolute paths under the file-specific
  body keys (`filepath`, `file_path`, `output_path`, `outputpath`) are
  resolved (symlinks included) and must live under the allowed roots
  (`BLENDER_AGENT_ALLOWED_DIRS`; defaults tightened later — see the
  Phase 1 review follow-ups above); violations return
  `403 PATH_NOT_ALLOWED`. Disable
  with `BLENDER_AGENT_FILE_GUARD=0` (logged warning). The generic
  `path` key is intentionally NOT guarded — it is the /batch route
  path, and guarding it broke batch requests.
- **Security integration tests** — `Tools/test/tools/security.test.ts`
  covers authenticated success, 401 (missing/wrong token), 403
  (browser Origin), exec-permission consistency and the path guard
  (negative: `/etc/...`; positive: temp dir).

### Fixed — Phase 1

- **`exec_status` tool always failed**: the addon route is
  `POST /exec/status` but the MCP tool used a GET passthrough.
- **Reported exec permission diverged from the effective one**:
  `/server/status` read `BLENDER_AGENT_ALLOW_EXEC == "1"` while the
  gate itself reads `BLENDER_AGENT_ALLOW_EXEC_PYTHON` (accepting
  1/true/yes/on). Both now use the single predicate
  `helpers.exec_python_allowed()`; `/server/status` also reports
  `internalAuth: true`.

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
