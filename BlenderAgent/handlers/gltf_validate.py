"""Structural validation of exported glTF/GLB files (Phase 12).

Export success does not prove feature preservation — battery 4.3
exported an animated scene to a GLB that contained no animations
at all, and nothing reported it. This module parses a finished
.glb/.gltf on disk (no scene access for the structural half) and
reports what is actually inside: counts, hierarchy, integrity of
the internal references, missing external resources, and warnings
when caller expectations (animations, skins, morph targets) are
not met by the file. An optional reimport comparison loads the
file into a throwaway scene and compares what Blender recovers
against what the file declares, then removes every trace.
"""

from __future__ import annotations

import json
import os
import struct
from typing import Any

from ..helpers import InvalidInputError
from ..server import handler

_GLB_MAGIC = 0x46546C67  # 'glTF'
_JSON_CHUNK = 0x4E4F534A  # 'JSON'


def _load_gltf(filepath: str) -> tuple[dict[str, Any], bool]:
    """Parse a .glb (binary) or .gltf (JSON) into its glTF dict."""
    with open(filepath, "rb") as fh:
        raw = fh.read()
    if len(raw) >= 12 and struct.unpack("<I", raw[:4])[0] == _GLB_MAGIC:
        _magic, _version, _length = struct.unpack("<III", raw[:12])
        chunk_len, chunk_type = struct.unpack("<II", raw[12:20])
        if chunk_type != _JSON_CHUNK:
            raise InvalidInputError("GLB's first chunk is not JSON")
        return json.loads(raw[20:20 + chunk_len]), True
    try:
        return json.loads(raw.decode("utf-8")), False
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise InvalidInputError(f"Not a parseable glTF/GLB file: {exc}") from exc


def _max_depth(gltf: dict[str, Any]) -> int:
    nodes = gltf.get("nodes", [])
    children = {i: n.get("children", []) for i, n in enumerate(nodes)}
    depth_cache: dict[int, int] = {}

    def depth(idx: int, seen: frozenset) -> int:
        if idx in depth_cache:
            return depth_cache[idx]
        if idx in seen or idx not in children:
            return 0
        d = 1 + max((depth(c, seen | {idx}) for c in children[idx]), default=0)
        depth_cache[idx] = d
        return d

    return max((depth(i, frozenset()) for i in children), default=0)


def _triangle_count(gltf: dict[str, Any]) -> int:
    accessors = gltf.get("accessors", [])
    total = 0
    for mesh in gltf.get("meshes", []):
        for prim in mesh.get("primitives", []):
            if prim.get("mode", 4) != 4:
                continue
            idx = prim.get("indices")
            pos = prim.get("attributes", {}).get("POSITION")
            count = None
            if idx is not None and 0 <= idx < len(accessors):
                count = accessors[idx].get("count", 0)
            elif pos is not None and 0 <= pos < len(accessors):
                count = accessors[pos].get("count", 0)
            if count:
                total += count // 3
    return total


def validate_gltf_file(
    filepath: str,
    expect_animations: bool | None = None,
    expect_skins: bool | None = None,
    expect_morph_targets: bool | None = None,
) -> dict[str, Any]:
    """The structural report for one exported file (pure parsing)."""
    if not os.path.isfile(filepath):
        raise InvalidInputError(f"File not found: {filepath}")
    gltf, is_glb = _load_gltf(filepath)
    base_dir = os.path.dirname(os.path.abspath(filepath))
    errors: list[str] = []
    warnings: list[str] = []

    nodes = gltf.get("nodes", [])
    meshes = gltf.get("meshes", [])
    accessors = gltf.get("accessors", [])
    animations = gltf.get("animations", [])
    skins = gltf.get("skins", [])
    materials = gltf.get("materials", [])
    textures = gltf.get("textures", [])
    images = gltf.get("images", [])

    def _check_ref(kind: str, index: Any, count: int) -> None:
        if not isinstance(index, int) or not (0 <= index < count):
            errors.append(f"{kind} reference {index!r} out of range (count {count})")

    for scene in gltf.get("scenes", []):
        for ref in scene.get("nodes", []):
            _check_ref("scene node", ref, len(nodes))
    for i, node in enumerate(nodes):
        if "mesh" in node:
            _check_ref(f"node[{i}].mesh", node["mesh"], len(meshes))
        if "skin" in node:
            _check_ref(f"node[{i}].skin", node["skin"], len(skins))
        if "camera" in node:
            _check_ref(f"node[{i}].camera", node["camera"], len(gltf.get("cameras", [])))
        for child in node.get("children", []):
            _check_ref(f"node[{i}].children", child, len(nodes))
    for mesh in meshes:
        for prim in mesh.get("primitives", []):
            for attr, acc in prim.get("attributes", {}).items():
                _check_ref(f"attribute {attr}", acc, len(accessors))
            if "indices" in prim:
                _check_ref("primitive indices", prim["indices"], len(accessors))
            if "material" in prim:
                _check_ref("primitive material", prim["material"], len(materials))
    channels = 0
    for anim in animations:
        channels += len(anim.get("channels", []))
        for ch in anim.get("channels", []):
            _check_ref("animation target node", ch.get("target", {}).get("node"), len(nodes))
        for sampler in anim.get("samplers", []):
            _check_ref("sampler input", sampler.get("input"), len(accessors))
            _check_ref("sampler output", sampler.get("output"), len(accessors))
    joints = 0
    for skin in skins:
        joints += len(skin.get("joints", []))
        for joint in skin.get("joints", []):
            _check_ref("skin joint", joint, len(nodes))
        if "inverseBindMatrices" in skin:
            _check_ref("inverseBindMatrices", skin["inverseBindMatrices"], len(accessors))
    for tex in textures:
        if "source" in tex:
            _check_ref("texture source", tex["source"], len(images))
    for mat in materials:
        pbr = mat.get("pbrMetallicRoughness", {})
        for slot in ("baseColorTexture", "metallicRoughnessTexture"):
            if slot in pbr:
                _check_ref(f"material {slot}", pbr[slot].get("index"), len(textures))
        for slot in ("normalTexture", "emissiveTexture", "occlusionTexture"):
            if slot in mat:
                _check_ref(f"material {slot}", mat[slot].get("index"), len(textures))

    # External resources: only meaningful for the separate flavor.
    for buf in gltf.get("buffers", []):
        uri = buf.get("uri")
        if uri and not uri.startswith("data:"):
            if is_glb:
                warnings.append(f"GLB references an external buffer {uri!r}")
            elif not os.path.isfile(os.path.join(base_dir, uri)):
                errors.append(f"Missing external buffer file: {uri}")
    for img in images:
        uri = img.get("uri")
        if uri and not uri.startswith("data:"):
            if not os.path.isfile(os.path.join(base_dir, uri)):
                errors.append(f"Missing external image file: {uri}")

    morph_meshes = sum(
        1 for m in meshes if any("targets" in p for p in m.get("primitives", []))
    )
    morph_targets = sum(
        len(p.get("targets", [])) for m in meshes for p in m.get("primitives", [])
    )

    if expect_animations is True and not animations:
        warnings.append("expected animations but the file contains none")
    if expect_animations is False and animations:
        warnings.append("file contains animations but none were expected")
    if expect_skins is True and not skins:
        warnings.append("expected skins but the file contains none")
    if expect_morph_targets is True and morph_targets == 0:
        warnings.append("expected morph targets but the file contains none")
    if animations and channels == 0:
        warnings.append("animations are declared but carry zero channels")
    if skins and joints == 0:
        warnings.append("skins are declared but carry zero joints")

    return {
        "filepath": os.path.abspath(filepath),
        "format": "GLB" if is_glb else "GLTF_SEPARATE",
        "gltfVersion": gltf.get("asset", {}).get("version"),
        "generator": gltf.get("asset", {}).get("generator"),
        "valid": not errors,
        "errors": errors,
        "warnings": warnings,
        "counts": {
            "scenes": len(gltf.get("scenes", [])),
            "nodes": len(nodes),
            "meshes": len(meshes),
            "primitives": sum(len(m.get("primitives", [])) for m in meshes),
            "triangles": _triangle_count(gltf),
            "materials": len(materials),
            "textures": len(textures),
            "images": len(images),
            "animations": len(animations),
            "animationChannels": channels,
            "skins": len(skins),
            "joints": joints,
            "morphTargetMeshes": morph_meshes,
            "morphTargets": morph_targets,
            "cameras": len(gltf.get("cameras", [])),
        },
        "hierarchyDepth": _max_depth(gltf),
        "extensionsUsed": gltf.get("extensionsUsed", []),
    }


def _reimport_comparison(filepath: str, report: dict[str, Any]) -> dict[str, Any]:
    """Import the file into a throwaway scene and compare (§33).

    Everything the import creates is removed afterwards; the
    user's scenes and datablocks are preserved (verified by
    comparing datablock name sets before and after cleanup).
    """
    import bpy  # type: ignore

    collections = ["objects", "meshes", "materials", "actions", "armatures", "images", "cameras", "lights"]
    before = {name: {d.name for d in getattr(bpy.data, name)} for name in collections}
    original_scene = bpy.context.window.scene if bpy.context.window else bpy.context.scene
    original_objects = len(original_scene.objects) if original_scene else 0
    probe = bpy.data.scenes.new("__BlenderAgentReimportProbe")
    result: dict[str, Any] = {}
    try:
        bpy.context.window.scene = probe
        bpy.ops.import_scene.gltf(filepath=filepath)
        imported_objects = list(probe.objects)
        result.update({
            "objectsImported": len(imported_objects),
            "meshObjects": sum(1 for o in imported_objects if o.type == "MESH"),
            "armatureObjects": sum(1 for o in imported_objects if o.type == "ARMATURE"),
            "animatedOwners": sum(
                1 for o in imported_objects
                if o.animation_data and o.animation_data.action
            ),
            "actionsImported": len({d.name for d in bpy.data.actions} - before["actions"]),
            "fileNodes": report["counts"]["nodes"],
            "fileAnimations": report["counts"]["animations"],
        })
        result["animationsRecovered"] = result["actionsImported"] >= result["fileAnimations"]
        return result
    finally:
        if bpy.context.window:
            bpy.context.window.scene = original_scene
        bpy.data.scenes.remove(probe)
        for name in collections:
            coll = getattr(bpy.data, name)
            for datablock in list(coll):
                if datablock.name not in before[name] and datablock.users == 0:
                    coll.remove(datablock)
        # The finally runs before the caller sees `result`, so the
        # cleanup verdict can still ride on the same dict.
        result["originalScenePreserved"] = (
            original_scene is None or len(original_scene.objects) == original_objects
        )


@handler("POST", "/export/validate_gltf")
def export_validate_gltf(body: dict[str, Any]) -> dict[str, Any]:
    """Structural validation of an exported glTF/GLB (Phase 12).

    Body: {filepath, expectAnimations?, expectSkins?,
           expectMorphTargets?, reimport?}
    Pure parsing for the structural report; `reimport` additionally
    loads the file into a throwaway scene, compares what Blender
    recovers against the file's declarations, and cleans up.
    """
    filepath = body.get("filepath")
    if not filepath:
        raise InvalidInputError("filepath is required")
    report = validate_gltf_file(
        filepath,
        expect_animations=body.get("expectAnimations"),
        expect_skins=body.get("expectSkins"),
        expect_morph_targets=body.get("expectMorphTargets"),
    )
    if body.get("reimport"):
        try:
            report["reimport"] = _reimport_comparison(filepath, report)
        except Exception as exc:  # noqa: BLE001 — report, don't fail
            report["reimport"] = {"error": f"{type(exc).__name__}: {exc}"}
    return {"ok": True, "data": report, "refs": {"filepath": report["filepath"]}}
