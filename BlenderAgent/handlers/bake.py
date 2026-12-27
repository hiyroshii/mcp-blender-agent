"""Bake handlers (B4) — Cycles bake to texture."""

from __future__ import annotations

import os
from typing import Any

from ..helpers import (
    InvalidInputError,
    composite_undo,
    get_object,
    set_active_and_selected,
    with_3dview_context,
)
from ..server import handler


_BAKE_TYPES = {
    "COMBINED", "AO", "SHADOW", "NORMAL", "UV", "ROUGHNESS",
    "EMIT", "ENVIRONMENT", "DIFFUSE", "GLOSSY", "TRANSMISSION", "POSITION",
}


@handler("POST", "/bake/setup_target_image")
def bake_setup_target_image(body: dict[str, Any]) -> dict[str, Any]:
    """Create an Image datablock and an Image Texture node selected on the
    material, ready for bake to land on it.
    """
    import bpy  # type: ignore

    obj = get_object(body.get("objectName"))
    image_name = body.get("imageName", f"Bake_{obj.name}")
    width = int(body.get("width", 1024))
    height = int(body.get("height", 1024))
    material_name = body.get("materialName")
    if not material_name:
        raise InvalidInputError("materialName is required")
    if material_name not in {s.material.name for s in obj.material_slots if s.material}:
        raise InvalidInputError(f"{obj.name!r} has no slot with material {material_name!r}")

    with composite_undo(f"bake_setup_target_image:{obj.name}/{image_name}"):
        img = bpy.data.images.get(image_name)
        if img is None:
            img = bpy.data.images.new(name=image_name, width=width, height=height, alpha=False)

        mat = bpy.data.materials[material_name]
        tree = mat.node_tree
        # Add image texture node and select+activate it
        tex = tree.nodes.new("ShaderNodeTexImage")
        tex.image = img
        for n in tree.nodes:
            n.select = False
        tex.select = True
        tree.nodes.active = tex

    return {
        "ok": True,
        "data": {
            "objectName": obj.name,
            "imageName": img.name,
            "materialName": material_name,
            "imageNodeName": tex.name,
        },
        "refs": {
            "objectName": obj.name,
            "imageName": img.name,
            "nodeName": tex.name,
        },
    }


def _active_image_node(obj) -> tuple[Any, Any] | tuple[None, None]:
    """(material, image-node) of the object's ACTIVE material slot's
    active image texture node — where a bake will land."""
    slot = obj.active_material_index
    if slot < 0 or slot >= len(obj.material_slots):
        return None, None
    mat = obj.material_slots[slot].material
    if mat is None or not mat.use_nodes or mat.node_tree is None:
        return mat, None
    active = mat.node_tree.nodes.active
    if active is not None and active.bl_idname == "ShaderNodeTexImage" and active.image:
        return mat, active
    return mat, None


def _pixel_stats(img) -> dict[str, Any] | None:
    """Sampled pixel statistics (Phase 7): mean + non-black fraction
    over at most ~8192 sampled pixels — cheap on big images."""
    if img is None or not img.has_data:
        return None
    pixels = img.pixels
    total = len(pixels)
    if total == 0:
        return None
    step = max(4, (total // 4 // 8192) * 4)  # keep RGBA groups aligned
    samples = 0
    total_value = 0.0
    non_black = 0
    for i in range(0, total - 3, step):
        r, g, b = pixels[i], pixels[i + 1], pixels[i + 2]
        total_value += (r + g + b) / 3.0
        if r > 1e-4 or g > 1e-4 or b > 1e-4:
            non_black += 1
        samples += 1
    if samples == 0:
        return None
    return {
        "mean": total_value / samples,
        "nonBlackFraction": non_black / samples,
        "samples": samples,
    }


@handler("POST", "/bake/validate")
def bake_validate(body: dict[str, Any]) -> dict[str, Any]:
    """Preflight a bake without running it (Phase 7).

    Body: {objectName}
    Reports each requirement separately — mesh, UV layer, material,
    active target image — so a failure says exactly what to fix
    (usually: run bake_setup_target_image first).
    """
    obj = get_object(body.get("objectName"))
    checks: list[dict[str, Any]] = []

    is_mesh = obj.type == "MESH"
    checks.append({
        "name": "isMesh", "ok": is_mesh,
        "detail": obj.type if not is_mesh else "MESH",
    })

    uv_layers: list[str] = []
    active_uv = None
    if is_mesh:
        uv_layers = [layer.name for layer in obj.data.uv_layers]
        active = obj.data.uv_layers.active
        active_uv = active.name if active else None
    checks.append({
        "name": "hasUVLayer", "ok": len(uv_layers) > 0,
        "detail": f"layers={uv_layers} active={active_uv}",
    })

    mat, node = _active_image_node(obj)
    checks.append({
        "name": "hasMaterial", "ok": mat is not None,
        "detail": mat.name if mat else "no material in the active slot",
    })
    image_info = None
    if node is not None:
        image_info = {
            "nodeName": node.name,
            "imageName": node.image.name,
            "size": [int(node.image.size[0]), int(node.image.size[1])],
            "colorspace": node.image.colorspace_settings.name,
        }
    checks.append({
        "name": "hasActiveImageNode", "ok": node is not None,
        "detail": image_info or "no active Image Texture node in the active material",
    })

    import bpy  # type: ignore

    ready = all(c["ok"] for c in checks)
    return {
        "ok": True,
        "data": {
            "objectName": obj.name,
            "ready": ready,
            "checks": checks,
            "engine": bpy.context.scene.render.engine,
            "engineNote": "bake_run switches the engine to CYCLES",
            "targetImage": image_info,
        },
        "refs": {"objectName": obj.name},
    }


@handler("POST", "/bake/run", timeout=900.0)
def bake_run(body: dict[str, Any]) -> dict[str, Any]:
    """Run `bpy.ops.object.bake` with full parameter passthrough.

    Body: {objectName: str, type: str (one of _BAKE_TYPES), samples?: int,
           useSelectedToActive?: bool, marginType?: 'EXTEND'|'ADJACENT_FACES',
           margin?: int, useClear?: bool}
    """
    import bpy  # type: ignore

    obj = get_object(body.get("objectName"))
    bake_type = (body.get("type") or "COMBINED").upper()
    if bake_type not in _BAKE_TYPES:
        raise InvalidInputError(f"bake type {bake_type!r} not in {sorted(_BAKE_TYPES)}")
    use_sel_to_active = bool(body.get("useSelectedToActive", False))
    margin = int(body.get("margin", 16))
    margin_type = body.get("marginType", "EXTEND")
    use_clear = bool(body.get("useClear", True))
    samples = body.get("samples")

    # Phase 7: optional verification — sampled pixel statistics of
    # the target image before/after, so the caller can confirm the
    # bake actually changed the image instead of trusting `ok`.
    verify = bool(body.get("verify", False))
    _, target_node = _active_image_node(obj)
    target_image = target_node.image if target_node is not None else None
    stats_before = _pixel_stats(target_image) if verify else None

    scene = bpy.context.scene
    with composite_undo(f"bake_run:{obj.name}/{bake_type}"):
        if scene.render.engine != "CYCLES":
            scene.render.engine = "CYCLES"
        if samples is not None:
            scene.cycles.samples = int(samples)
        set_active_and_selected(obj)
        with with_3dview_context():
            bpy.ops.object.bake(
                type=bake_type,
                use_selected_to_active=use_sel_to_active,
                margin=margin,
                margin_type=margin_type,
                use_clear=use_clear,
            )

    data: dict[str, Any] = {
        "objectName": obj.name,
        "bakeType": bake_type,
        "samples": scene.cycles.samples,
    }
    warnings: list[str] = []
    if verify:
        stats_after = _pixel_stats(target_image)
        changed = None
        if stats_before is not None and stats_after is not None:
            changed = (
                abs(stats_after["mean"] - stats_before["mean"]) > 1e-6
                or abs(stats_after["nonBlackFraction"] - stats_before["nonBlackFraction"]) > 1e-6
            )
        elif stats_after is not None:
            changed = stats_after["nonBlackFraction"] > 0
        data["verification"] = {
            "targetImage": target_image.name if target_image else None,
            "before": stats_before,
            "after": stats_after,
            "imageChanged": changed,
        }
        if changed is False:
            warnings.append(
                "Verification: the target image did not change — the bake may "
                "have landed elsewhere or produced an empty result."
            )
        if target_image is None:
            warnings.append(
                "Verification requested but no active image node was found; "
                "run bake_validate to diagnose."
            )
    return {
        "ok": True,
        "data": data,
        "refs": {"objectName": obj.name},
        "warnings": warnings,
    }


@handler("POST", "/image/save_as")
def image_save_as(body: dict[str, Any]) -> dict[str, Any]:
    import bpy  # type: ignore
    name = body.get("imageName")
    filepath = body.get("filepath")
    if not name or not filepath:
        raise InvalidInputError("imageName and filepath are required")
    img = bpy.data.images.get(name)
    if img is None:
        raise InvalidInputError(f"image {name!r} not found")
    d = os.path.dirname(filepath)
    if d and not os.path.isdir(d):
        os.makedirs(d, exist_ok=True)
    img.filepath_raw = filepath
    img.file_format = body.get("fileFormat", "PNG")
    img.save()
    return {
        "ok": True,
        "data": {"imageName": img.name, "filepath": filepath},
        "refs": {"imageName": img.name, "filepath": filepath},
    }
