/**
 * Phase 4 — tool profiles.
 *
 * The server exposes 220+ tools; every tool definition costs client
 * context. A profile restricts which tools are registered, chosen at
 * startup via BLENDER_AGENT_TOOL_PROFILE:
 *
 *   complete      (default) every tool — unchanged behaviour.
 *   administrator every tool, named for deployments that want the
 *                 full surface labelled as such; it is the only
 *                 non-default profile that includes admin-only tools.
 *   essential     a small curated set for simple operate-and-render
 *                 work (~30 tools).
 *   modeling      modeling + materials + shared scene/object basics.
 *   rendering     cameras, lights, render, vision + shared basics.
 *   animation     actions, keyframes, drivers + shared basics.
 *   rigging       armatures, bones, constraints + shared basics.
 *   hybrid        Phase 13: the essential set PLUS the raw Python
 *                 escape hatch (exec_python/exec_status) — and
 *                 nothing else. Deliberately separated from every
 *                 other profile: since Phase 13 the exec tools are
 *                 exposed ONLY here, not even in complete or
 *                 administrator. Selecting this profile is the
 *                 operator's deliberate opt-in, and it is only the
 *                 first lock — the addon ALSO requires
 *                 BLENDER_AGENT_ALLOW_EXEC_PYTHON=1 in its own
 *                 environment before anything executes.
 *
 * Admin-only tools (process lifecycle, the generic /batch runner,
 * external generation) are NEVER exposed outside
 * complete/administrator. Unknown profile names abort startup with
 * the valid list — a typo must not silently widen or shrink the
 * surface.
 */

export const PROFILE_NAMES = [
  "complete",
  "essential",
  "modeling",
  "rendering",
  "animation",
  "rigging",
  "administrator",
  "hybrid",
] as const;
export type ProfileName = (typeof PROFILE_NAMES)[number];

let cached: ProfileName | null = null;

export function activeProfile(): ProfileName {
  if (cached) return cached;
  const raw = (process.env.BLENDER_AGENT_TOOL_PROFILE ?? "complete").toLowerCase();
  if (!(PROFILE_NAMES as readonly string[]).includes(raw)) {
    throw new Error(
      `Unknown BLENDER_AGENT_TOOL_PROFILE "${raw}". Valid profiles: ${PROFILE_NAMES.join(", ")}.`,
    );
  }
  cached = raw as ProfileName;
  if (cached === "hybrid") {
    console.error(
      "[blender-agent] WARNING: hybrid profile — exec_python runs ARBITRARY Python " +
        "inside Blender. It is not a typed tool: no input validation, no undo " +
        "discipline, no path guard. It also stays inert until the addon is started " +
        "with BLENDER_AGENT_ALLOW_EXEC_PYTHON=1. Prefer the typed tools.",
    );
  }
  return cached;
}

/** Tools recorded as exposed during registration (for startup logs/tests). */
const exposed: string[] = [];
export function recordExposed(names: string[]): void {
  exposed.push(...names);
}
export function exposedTools(): readonly string[] {
  return exposed;
}

/** Admin-only: lifecycle, generic batch, external AI. */
const ADMIN_ONLY_EXACT = new Set([
  "batch",
  "blender_launch",
  "blender_quit",
  "addon_restart",
  "server_shutdown",
  "server_handlers",
  "generate_image_to_3d",
  "file_pack_all",
  "file_unpack_all",
  "file_append_data",
]);

function isAdminOnly(name: string): boolean {
  return ADMIN_ONLY_EXACT.has(name);
}

/**
 * Hybrid-only (Phase 13): the raw Python escape hatch lives in the
 * hybrid profile ALONE — deliberately separated from every main
 * profile, including complete and administrator.
 */
const HYBRID_ONLY_EXACT = new Set(["exec_python", "exec_status"]);

function isHybridOnly(name: string): boolean {
  return HYBRID_ONLY_EXACT.has(name);
}

/** Curated minimal set for the essential profile. */
export const ESSENTIAL_TOOLS = new Set([
  "server_status",
  "environment_capabilities",
  "scene_list",
  "scene_set_active",
  "collection_list",
  "collection_create",
  "object_list",
  "object_get_info",
  "object_create",
  "object_delete",
  "object_rename",
  "object_set_transform",
  "object_create_many",
  "transform_set_many",
  "material_create",
  "material_set_principled",
  "material_inspect",
  "material_assign_slot",
  "material_assign_many",
  "camera_create",
  "camera_set_active",
  "light_create",
  "world_create",
  "render_set_engine",
  "render_set_resolution",
  "render_set_cycles_samples",
  "render_render_still",
  "vision_render_preview",
  "file_new",
  "file_open",
  "file_save",
  "file_save_as",
  "import_obj",
  "import_gltf",
  "export_gltf",
]);

/** Prefix → content categories. Shared basics ride every content profile. */
const SHARED_PREFIXES = ["scene_", "collection_", "view_layer_", "object_", "import_", "export_", "library_"];
const CATEGORY_PREFIXES: Record<string, string[]> = {
  modeling: [
    "mesh_", "modifier_", "uv_", "sculpt_", "material_", "shader_", "node_", "geo_",
    "parametric_", "socket_", "collision_", "asset_", "curve_", "text_",
  ],
  rendering: ["camera_", "light_", "world_", "render_", "compositor_", "vision_", "bake_", "postproc_", "image_"],
  animation: ["action_", "nla_", "keyframe_", "fcurve_", "driver_", "anim_", "animation_"],
  rigging: ["armature_", "bone_", "vertex_", "metahuman_"],
};
/** Tools belonging to two content categories at once. */
const DUAL_CATEGORY: Record<string, string[]> = {
  shape_key_add: ["animation", "rigging"],
  shape_key_rename: ["animation", "rigging"],
  shape_key_set_value: ["animation", "rigging"],
  pose_set: ["animation", "rigging"],
  mesh_parent_to_armature: ["rigging"],
};
const BATCH_TOOLS: Record<string, string[]> = {
  object_create_many: ["modeling"],
  material_assign_many: ["modeling"],
  transform_set_many: ["modeling"],
};

function categoriesOf(name: string): string[] {
  if (DUAL_CATEGORY[name]) return DUAL_CATEGORY[name];
  if (BATCH_TOOLS[name]) return BATCH_TOOLS[name];
  if (SHARED_PREFIXES.some((p) => name.startsWith(p))) return ["modeling", "rendering", "animation", "rigging"];
  if (name === "server_status" || name === "environment_capabilities") {
    return ["modeling", "rendering", "animation", "rigging"];
  }
  if (name.startsWith("file_")) return ["modeling", "rendering", "animation", "rigging"];
  for (const [cat, prefixes] of Object.entries(CATEGORY_PREFIXES)) {
    if (prefixes.some((p) => name.startsWith(p))) return [cat];
  }
  return [];
}

export function toolAllowed(name: string, profile: ProfileName = activeProfile()): boolean {
  if (isHybridOnly(name)) return profile === "hybrid";
  if (profile === "hybrid") return ESSENTIAL_TOOLS.has(name);
  if (profile === "complete" || profile === "administrator") return true;
  if (isAdminOnly(name)) return false;
  if (profile === "essential") return ESSENTIAL_TOOLS.has(name);
  return categoriesOf(name).includes(profile);
}
