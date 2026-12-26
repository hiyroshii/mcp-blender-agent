"""File IO handlers (B9.E)."""

from __future__ import annotations

import os
from typing import Any

from ..helpers import InvalidInputError, composite_undo
from ..server import handler


@handler("POST", "/file/new")
def file_new(body: dict[str, Any]) -> dict[str, Any]:
    """Reset the current Blender session to a fresh empty .blend file."""
    import bpy  # type: ignore
    empty = bool(body.get("empty", False))
    bpy.ops.wm.read_homefile(use_empty=empty)
    return {"ok": True, "data": {"filepath": bpy.data.filepath, "empty": empty, "sceneName": bpy.context.scene.name}, "refs": {"sceneName": bpy.context.scene.name}}


@handler("POST", "/file/save")
def file_save(_body: dict[str, Any]) -> dict[str, Any]:
    import bpy  # type: ignore
    if not bpy.data.filepath:
        raise InvalidInputError("no active filepath; use /file/save_as first")
    bpy.ops.wm.save_as_mainfile(filepath=bpy.data.filepath)
    return {"ok": True, "data": {"filepath": bpy.data.filepath}}


@handler("POST", "/file/save_as")
def file_save_as(body: dict[str, Any]) -> dict[str, Any]:
    import bpy  # type: ignore
    filepath = body.get("filepath")
    if not filepath:
        raise InvalidInputError("filepath is required")
    bpy.ops.wm.save_as_mainfile(filepath=filepath)
    return {"ok": True, "data": {"filepath": filepath}, "refs": {"filepath": filepath}}


@handler("POST", "/file/open")
def file_open(body: dict[str, Any]) -> dict[str, Any]:
    import bpy  # type: ignore
    filepath = body.get("filepath")
    if not filepath:
        raise InvalidInputError("filepath is required")
    if not os.path.isfile(filepath):
        raise InvalidInputError(f"file does not exist: {filepath}")
    bpy.ops.wm.open_mainfile(filepath=filepath)
    return {"ok": True, "data": {"filepath": filepath}, "refs": {"filepath": filepath}}


_APPEND_COLLECTIONS = {
    "Object": "objects", "Collection": "collections", "Mesh": "meshes",
    "Curve": "curves", "MetaBall": "metaballs", "Material": "materials",
    "Texture": "textures", "Image": "images", "Action": "actions",
    "Armature": "armatures", "Camera": "cameras", "Light": "lights",
    "World": "worlds", "NodeGroup": "node_groups", "GreasePencil": "grease_pencils",
    "Text": "texts", "Font": "fonts", "Sound": "sounds", "MovieClip": "movieclips",
    "Mask": "masks", "ParticleSettings": "particles", "ShapeKey": "shape_keys",
    "Palette": "palettes", "PaintCurve": "paint_curves", "WorkSpace": "workspaces",
}


def _json_safe_datablock(item: Any, datablock_type: str) -> dict[str, Any]:
    """Return a primitive-only description; never leak a bpy RNA reference."""
    result: dict[str, Any] = {"name": str(item.name), "datablockType": datablock_type}
    for attribute in ("type", "users"):
        try:
            value = getattr(item, attribute, None)
            if isinstance(value, (str, int, float, bool)) or value is None:
                result[attribute] = value
        except (ReferenceError, RuntimeError, AttributeError):
            pass
    try:
        library = getattr(item, "library", None)
        result["library"] = library.filepath if library is not None else None
    except (ReferenceError, RuntimeError, AttributeError):
        pass
    return result


def _source_datablock_matches(item: Any, filepath: str) -> bool:
    """Only treat a same-named datablock as present when it came from this library."""
    try:
        library = item.library
        origin = library.filepath if library is not None else item.get("_blender_agent_append_source")
        return bool(origin) and os.path.normcase(os.path.realpath(bpy_path(origin))) == os.path.normcase(os.path.realpath(filepath))
    except (ReferenceError, RuntimeError, AttributeError, OSError):
        return False


def bpy_path(filepath: str) -> str:
    import bpy  # type: ignore
    return bpy.path.abspath(filepath)


@handler("POST", "/file/append_data")
def file_append_data(body: dict[str, Any]) -> dict[str, Any]:
    """Append datablocks idempotently and return JSON-safe identifiers/metadata."""
    import bpy  # type: ignore
    filepath = body.get("filepath")
    datablock_type = body.get("datablockType", "Object")
    names = body.get("names", [])
    if not filepath or not isinstance(names, list) or not names:
        raise InvalidInputError("filepath and names are required")
    if not all(isinstance(name, str) for name in names):
        raise InvalidInputError("names must contain only strings")
    if not os.path.isfile(filepath):
        raise InvalidInputError(f"file does not exist: {filepath}")
    collection_name = _APPEND_COLLECTIONS.get(datablock_type)
    if collection_name is None:
        raise InvalidInputError(f"unknown datablock type {datablock_type!r}")

    requested = list(dict.fromkeys(names))
    target_collection = getattr(bpy.data, collection_name, None)
    if target_collection is None:
        raise InvalidInputError(f"unsupported datablock type {datablock_type!r}")
    existing_before = {
        name for name in requested
        if target_collection.get(name) is not None
        and _source_datablock_matches(target_collection.get(name), filepath)
    }
    preexisting_names = {item.name for item in target_collection}
    all_collections = [
        collection for attr in _APPEND_COLLECTIONS.values()
        if (collection := getattr(bpy.data, attr, None)) is not None
    ]
    all_names_before = [(collection, {item.name for item in collection}) for collection in all_collections]
    missing: list[str] = []
    loaded_names: list[str] = []

    with composite_undo(f"file_append_data:{datablock_type}"):
        try:
            with bpy.data.libraries.load(filepath, link=False) as (data_from, data_to):
                source_collection = getattr(data_from, collection_name, None)
                destination_collection = getattr(data_to, collection_name, None)
                if source_collection is None or destination_collection is None:
                    raise InvalidInputError(f"unsupported datablock type {datablock_type!r}")
                available = set(source_collection)
                load_names = [name for name in requested if name in available and name not in existing_before]
                missing = [name for name in requested if name not in available]
                collisions = [name for name in load_names if name in preexisting_names]
                if collisions:
                    raise InvalidInputError(
                        f"cannot append {datablock_type} {collisions[0]!r}: a datablock with that name already exists from another source"
                    )
                setattr(data_to, collection_name, load_names)
            loaded_items = list(getattr(data_to, collection_name) or [])
            loaded_names = [str(item.name) for item in loaded_items]
            for collection, previous_names in all_names_before:
                for item in collection:
                    if item.name not in previous_names:
                        try:
                            item["_blender_agent_append_source"] = os.path.realpath(filepath)
                        except (TypeError, AttributeError, RuntimeError, ReferenceError):
                            pass
        except InvalidInputError:
            raise
        except (ValueError, RuntimeError, OSError) as exc:
            raise InvalidInputError(f"cannot append from {filepath!r}: {exc}") from exc

        if datablock_type == "Object":
            scene_objects = bpy.context.scene.collection.objects
            for name in loaded_names:
                obj = bpy.data.objects.get(name)
                if obj is not None and scene_objects.get(name) is None:
                    scene_objects.link(obj)
        elif datablock_type == "Collection":
            scene_children = bpy.context.scene.collection.children
            for name in loaded_names:
                collection = bpy.data.collections.get(name)
                if collection is not None and scene_children.get(name) is None:
                    scene_children.link(collection)

    existing_after = {name for name in requested if target_collection.get(name) is not None}
    result_items = []
    for name in requested:
        if name in loaded_names:
            result_items.append(next(item for item in loaded_items if item.name == name))
        elif name in existing_before:
            result_items.append(target_collection[name])
    result_names = [str(item.name) for item in result_items]
    already_present = [str(target_collection[name].name) for name in requested if name in existing_before]
    datablocks = [_json_safe_datablock(item, datablock_type) for item in result_items]
    return {
        "ok": True,
        "data": {"filepath": filepath, "datablockType": datablock_type,
                 "appended": result_names, "loaded": loaded_names,
                 "alreadyPresent": already_present, "missing": missing,
                 "count": len(datablocks), "datablocks": datablocks},
        "refs": {"datablockNames": result_names, "datablockType": datablock_type},
    }


@handler("POST", "/file/pack_all")
def file_pack_all(_body: dict[str, Any]) -> dict[str, Any]:
    import bpy  # type: ignore
    bpy.ops.file.pack_all()
    return {"ok": True, "data": {"packed": True}}


@handler("POST", "/file/unpack_all")
def file_unpack_all(body: dict[str, Any]) -> dict[str, Any]:
    import bpy  # type: ignore
    method = body.get("method", "USE_LOCAL")
    bpy.ops.file.unpack_all(method=method)
    return {"ok": True, "data": {"unpacked": True, "method": method}}
