"""FBX static / glTF / collection-batch export handlers (B1 + B2)."""

from __future__ import annotations

import os
from typing import Any

from ..helpers import (
    ExportFailedError,
    InvalidInputError,
    composite_undo,
    get_collection,
    get_object,
    set_active_and_selected,
)
from ..server import handler


def _ensure_dir(filepath: str) -> None:
    d = os.path.dirname(filepath)
    if d and not os.path.isdir(d):
        os.makedirs(d, exist_ok=True)


def _select_objects(names: list[str]) -> list[Any]:
    import bpy  # type: ignore
    for o in bpy.data.objects:
        o.select_set(False)
    selected: list[Any] = []
    for n in names:
        obj = get_object(n)
        obj.select_set(True)
        selected.append(obj)
    if selected:
        bpy.context.view_layer.objects.active = selected[0]
    return selected


@handler("POST", "/export/fbx_static")
def export_fbx_static(body: dict[str, Any]) -> dict[str, Any]:
    """Export selected objects as a static-mesh FBX with full UE5-compatible defaults.

    Per UE-TARGETS.md §7 — axis_forward='-Z', axis_up='Y', global_scale=1.0,
    apply_unit_scale=True, use_armature_deform_only=True, add_leaf_bones=False.
    """
    import bpy  # type: ignore

    filepath = body.get("filepath")
    if not filepath:
        raise InvalidInputError("filepath is required")
    object_names = body.get("objectNames", [])
    if not isinstance(object_names, list) or not object_names:
        raise InvalidInputError("objectNames must be a non-empty list")

    _ensure_dir(filepath)

    selected = _select_objects(object_names)
    if not selected:
        raise ExportFailedError("No objects resolved for export")

    params = {
        "filepath": filepath,
        "use_selection": True,
        "global_scale": float(body.get("globalScale", 1.0)),
        "apply_unit_scale": bool(body.get("applyUnitScale", True)),
        "apply_scale_options": body.get("applyScaleOptions", "FBX_SCALE_NONE"),
        "axis_forward": body.get("axisForward", "-Z"),
        "axis_up": body.get("axisUp", "Y"),
        "object_types": set(body.get("objectTypes", ["MESH", "EMPTY"])),
        "use_mesh_modifiers": bool(body.get("useMeshModifiers", True)),
        "mesh_smooth_type": body.get("meshSmoothType", "FACE"),
        "use_subsurf": bool(body.get("useSubsurf", False)),
        "use_mesh_edges": bool(body.get("useMeshEdges", False)),
        "use_tspace": bool(body.get("useTspace", True)),
        "use_triangles": bool(body.get("useTriangles", False)),
        "use_custom_props": bool(body.get("useCustomProps", False)),
        "add_leaf_bones": bool(body.get("addLeafBones", False)),
        "primary_bone_axis": body.get("primaryBoneAxis", "Y"),
        "secondary_bone_axis": body.get("secondaryBoneAxis", "X"),
        "use_armature_deform_only": bool(body.get("useArmatureDeformOnly", True)),
        "bake_anim": bool(body.get("bakeAnim", False)),
        "path_mode": body.get("pathMode", "AUTO"),
        "embed_textures": bool(body.get("embedTextures", False)),
        "batch_mode": body.get("batchMode", "OFF"),
        "bake_space_transform": bool(body.get("bakeSpaceTransform", False)),
    }

    try:
        bpy.ops.export_scene.fbx(**params)
    except Exception as exc:  # noqa: BLE001
        raise ExportFailedError(f"FBX export failed: {exc}") from exc

    return {
        "ok": True,
        "data": {
            "filepath": os.path.abspath(filepath),
            "exportedObjects": [o.name for o in selected],
            "objectCount": len(selected),
        },
        "refs": {"filepath": os.path.abspath(filepath)},
        "nextSteps": [
            "Import the FBX into UE5 as Static Mesh.",
            "Verify UCX_*/UBX_* children become collision primitives.",
        ],
    }


@handler("POST", "/export/fbx_collection_batch")
def export_fbx_collection_batch(body: dict[str, Any]) -> dict[str, Any]:
    """Export each top-level child of a collection as its own FBX file.

    Body: {collectionName: str, outputDirectory: str,
           filenameTemplate?: str (default 'SM_{ObjectName}.fbx'),
           includeCollisionChildren?: bool (default true),
           ...standard FBX params...}
    """
    import bpy  # type: ignore

    col = get_collection(body.get("collectionName"))
    out_dir = body.get("outputDirectory")
    if not out_dir:
        raise InvalidInputError("outputDirectory is required")
    template = body.get("filenameTemplate", "SM_{ObjectName}.fbx")
    include_collision = bool(body.get("includeCollisionChildren", True))

    os.makedirs(out_dir, exist_ok=True)

    exported: list[str] = []
    failures: list[dict[str, str]] = []

    base_params = dict(body)
    base_params.pop("collectionName", None)
    base_params.pop("outputDirectory", None)
    base_params.pop("filenameTemplate", None)
    base_params.pop("includeCollisionChildren", None)

    with composite_undo(f"export_fbx_collection_batch:{col.name}"):
        for obj in list(col.objects):
            if obj.parent is not None:
                # Skip children — they're exported as part of their parent
                continue
            filename = template.replace("{ObjectName}", obj.name)
            filepath = os.path.join(out_dir, filename)
            names = [obj.name]
            if include_collision:
                for child in obj.children:
                    if child.name.startswith(("UCX_", "UBX_", "USP_", "UCP_", "SOCKET_", "LOD_")):
                        names.append(child.name)
            try:
                export_fbx_static({**base_params, "filepath": filepath, "objectNames": names})
                exported.append(filepath)
            except Exception as exc:  # noqa: BLE001
                failures.append({"object": obj.name, "error": str(exc)})

    return {
        "ok": True,
        "data": {
            "collectionName": col.name,
            "outputDirectory": os.path.abspath(out_dir),
            "exportedCount": len(exported),
            "failureCount": len(failures),
            "failures": failures,
        },
        "refs": {"filepaths": exported},
    }


# Phase 12 presets: named bundles of exporter parameters for the
# asset classes the studio produces. Every preset excludes cameras
# and lights (helpers the asset does not need). Preset values are
# defaults — any explicit body parameter overrides them.
_GLTF_PRESETS: dict[str, dict[str, Any]] = {
    "static": {
        "export_animations": False, "export_skins": False,
        "export_morph": False, "export_apply": True,
        "export_cameras": False, "export_lights": False,
    },
    "articulated": {
        "export_animations": True, "export_animation_mode": "ACTIONS",
        "export_skins": False, "export_morph": True,
        "export_apply": True, "export_cameras": False, "export_lights": False,
    },
    "rigged_character": {
        "export_animations": True, "export_animation_mode": "ACTIONS",
        "export_skins": True, "export_morph": True,
        "export_apply": True, "export_cameras": False, "export_lights": False,
    },
    "animated": {
        "export_animations": True, "export_animation_mode": "SCENE",
        "export_skins": True, "export_morph": True,
        "export_morph_animation": True, "export_apply": True,
        "export_cameras": False, "export_lights": False,
    },
    "pbr_baked": {
        "export_animations": False, "export_skins": False,
        "export_morph": True, "export_apply": True,
        "export_cameras": False, "export_lights": False,
    },
}


def _gltf_supported_params() -> set[str]:
    """The exporter parameters THIS Blender actually offers."""
    import bpy  # type: ignore

    props = bpy.ops.export_scene.gltf.get_rna_type().properties
    return {p.identifier for p in props}


def _gltf_animation_modes() -> list[str]:
    import bpy  # type: ignore

    props = bpy.ops.export_scene.gltf.get_rna_type().properties
    for prop in props:
        if prop.identifier == "export_animation_mode":
            return [item.identifier for item in prop.enum_items]
    return []


@handler("POST", "/export/gltf")
def export_gltf(body: dict[str, Any]) -> dict[str, Any]:
    """Export selection as glTF 2.0 (.glb or .gltf).

    Phase 12: presets for the studio's asset classes, explicit
    animation/skin/morph controls validated against the running
    exporter's real parameter set, and a structural validation of
    the produced file in the response — export success alone does
    not prove anything survived.

    DEFAULT CHANGE (deliberate): with no preset and no explicit
    exportAnimations, animations are now exported (the exporter's
    own default). The previous handler default of False silently
    stripped every animation from battery 4.3's grimoire GLB.
    """
    import bpy  # type: ignore

    from .gltf_validate import validate_gltf_file

    filepath = body.get("filepath")
    if not filepath:
        raise InvalidInputError("filepath is required")
    object_names = body.get("objectNames", [])
    if not isinstance(object_names, list) or not object_names:
        raise InvalidInputError("objectNames must be a non-empty list")

    preset_name = body.get("preset")
    if preset_name is not None and preset_name not in _GLTF_PRESETS:
        raise InvalidInputError(
            f"Unknown preset {preset_name!r}. Available: {sorted(_GLTF_PRESETS)}"
        )
    supported = _gltf_supported_params()

    params: dict[str, Any] = {
        "filepath": filepath,
        "use_selection": True,
        "export_format": body.get("exportFormat", "GLB"),
        "export_yup": bool(body.get("exportYup", True)),
        "export_extras": bool(body.get("exportExtras", False)),
    }
    if preset_name is not None:
        params.update(_GLTF_PRESETS[preset_name])
    # Explicit controls override the preset (and the defaults).
    explicit: dict[str, Any] = {}
    if "exportAnimations" in body:
        explicit["export_animations"] = bool(body["exportAnimations"])
    if "exportSkins" in body:
        explicit["export_skins"] = bool(body["exportSkins"])
    if "exportMorph" in body:
        explicit["export_morph"] = bool(body["exportMorph"])
    if "exportApply" in body:
        explicit["export_apply"] = bool(body["exportApply"])
    if "exportAnimationMode" in body:
        modes = _gltf_animation_modes()
        mode = str(body["exportAnimationMode"])
        if modes and mode not in modes:
            raise InvalidInputError(
                f"Unknown exportAnimationMode {mode!r}. Available: {modes}"
            )
        explicit["export_animation_mode"] = mode
    params.update(explicit)
    if preset_name is None and "exportAnimations" not in body:
        params["export_animations"] = True
    # Preset internals are filtered to what this exporter offers
    # (versions differ); explicit requests fail loudly instead.
    for key in list(params):
        if key not in supported and key not in ("filepath", "use_selection"):
            if key in explicit:
                raise InvalidInputError(
                    f"Exporter on this Blender does not offer {key!r}"
                )
            del params[key]

    _ensure_dir(filepath)
    _select_objects(object_names)
    try:
        bpy.ops.export_scene.gltf(**params)
    except Exception as exc:  # noqa: BLE001
        raise ExportFailedError(f"glTF export failed: {exc}") from exc

    validation = validate_gltf_file(
        filepath,
        expect_animations=params.get("export_animations"),
        expect_skins=params.get("export_skins"),
    )
    return {
        "ok": True,
        "data": {
            "filepath": os.path.abspath(filepath),
            "objectCount": len(object_names),
            "preset": preset_name,
            "exportAnimations": params.get("export_animations"),
            "animationMode": params.get("export_animation_mode"),
            "validation": validation,
        },
        "refs": {"filepath": os.path.abspath(filepath)},
    }
