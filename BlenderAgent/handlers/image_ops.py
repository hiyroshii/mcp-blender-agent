"""Image/texture inventory and settings (Phase 7).

Texture management was thin: an agent could build a PBR material
from textures but could not list the images in the file, check a
texture's colorspace (the classic silent bug: a roughness/normal map
left in sRGB), or change it. These handlers cover that.
"""

from __future__ import annotations

from typing import Any

from ..helpers import InvalidInputError, composite_undo
from ..server import handler


def _get_image(name: Any):
    import bpy  # type: ignore

    img = bpy.data.images.get(name) if name else None
    if img is None:
        raise InvalidInputError(f"image {name!r} not found")
    return img


def _describe(img) -> dict[str, Any]:
    return {
        "name": img.name,
        "size": [int(img.size[0]), int(img.size[1])],
        "colorspace": img.colorspace_settings.name,
        "filepath": img.filepath,
        "source": img.source,
        "users": img.users,
        "hasData": bool(img.has_data),
        "isDirty": bool(img.dirty) if hasattr(img, "dirty") else False,
        "alphaMode": getattr(img, "alpha_mode", None),
        "depth": int(img.depth) if hasattr(img, "depth") else None,
    }


@handler("POST", "/image/list")
def image_list(body: dict[str, Any]) -> dict[str, Any]:
    """List every image datablock with size, colorspace and users."""
    import bpy  # type: ignore

    images = [_describe(img) for img in bpy.data.images]
    return {"ok": True, "data": {"images": images, "count": len(images)}}


@handler("POST", "/image/inspect")
def image_inspect(body: dict[str, Any]) -> dict[str, Any]:
    """Detail for one image. Body: {imageName}"""
    img = _get_image(body.get("imageName"))
    return {"ok": True, "data": _describe(img), "refs": {"imageName": img.name}}


@handler("POST", "/image/set_colorspace")
def image_set_colorspace(body: dict[str, Any]) -> dict[str, Any]:
    """Set an image's colorspace (e.g. 'Non-Color' for data maps).

    Body: {imageName, colorspace}
    Wrong colorspaces are a silent quality bug — data maps (roughness,
    normal, metallic) must be Non-Color; color maps sRGB.
    """
    img = _get_image(body.get("imageName"))
    colorspace = body.get("colorspace")
    if not colorspace:
        raise InvalidInputError("colorspace is required (e.g. 'sRGB', 'Non-Color', 'Linear')")
    with composite_undo(f"image_set_colorspace:{img.name}"):
        try:
            img.colorspace_settings.name = colorspace
        except (TypeError, ValueError) as exc:
            raise InvalidInputError(
                f"colorspace {colorspace!r} is not available in this Blender's "
                f"color management config: {exc}"
            ) from exc
    return {
        "ok": True,
        "data": {"imageName": img.name, "colorspace": img.colorspace_settings.name},
        "refs": {"imageName": img.name},
    }
