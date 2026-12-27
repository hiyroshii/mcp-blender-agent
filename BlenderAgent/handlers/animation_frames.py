"""Frame control, datablock keyframes, animation inspection (Phase 9).

Battery 4.3 left three concrete gaps, all closed here:

- There was no discoverable way to set the current frame and read
  the EVALUATED state at that frame (the workaround was rendering
  one-frame animations). /scene/set_frame sets the frame and can
  report evaluated world bounding boxes in the same call.
- keyframe_add only reaches OBJECT properties. Light energy lives
  on the light datablock; material node inputs live on the node
  tree's own animation data (probed on Blender 4.2: the action lands
  on the ShaderNodeTree, not the material). /keyframe/datablock and
  /keyframe/material_node_input route each case correctly.
- There was no scene-level animation map. /animation/inspect
  reports the frame state, every animated ID with its action and
  keyframe span, and every action in the file.
"""

from __future__ import annotations

import math
from typing import Any

from ..helpers import InvalidInputError, ObjectNotFoundError, composite_undo, get_object
from ..server import handler


def _check_frame(frame: Any) -> int:
    if type(frame) is not int:
        raise InvalidInputError(f"frame must be an integer (got {frame!r})")
    return frame


@handler("POST", "/scene/set_frame")
def scene_set_frame(body: dict[str, Any]) -> dict[str, Any]:
    """Set the current frame (evaluating the scene) and optionally
    report evaluated world bounding boxes at that frame.

    Body: {frame: int, evaluateObjects?: [str, ...]}
    This is the arbitrary-frame inspection the grimoire battery had
    to fake with one-frame renders.
    """
    import bpy  # type: ignore

    from .parenting import _evaluated_world_bbox

    frame = _check_frame(body.get("frame"))
    names = body.get("evaluateObjects") or []
    objects = []
    for name in names:
        obj = get_object(name)
        if obj is None:
            raise ObjectNotFoundError(f"Object {name!r} not found")
        objects.append(obj)
    scene = bpy.context.scene
    scene.frame_set(frame)
    evaluated: dict[str, Any] = {}
    for obj in objects:
        bbox = _evaluated_world_bbox(obj)
        evaluated[obj.name] = {"boundingBoxWorld": bbox}
    return {
        "ok": True,
        "data": {
            "frameCurrent": scene.frame_current,
            "frameStart": scene.frame_start,
            "frameEnd": scene.frame_end,
            "fps": scene.render.fps,
            "evaluated": evaluated,
        },
    }


def _resolve_datablock(body: dict[str, Any]):
    """Resolve the ID to keyframe for /keyframe/datablock."""
    import bpy  # type: ignore

    target_type = (body.get("targetType") or "").lower()
    if target_type == "object_data":
        obj = get_object(body.get("objectName"))
        if obj is None:
            raise ObjectNotFoundError(f"Object {body.get('objectName')!r} not found")
        return obj.data, f"{obj.name}.data"
    if target_type == "material":
        name = body.get("materialName")
        mat = bpy.data.materials.get(name) if name else None
        if mat is None:
            raise ObjectNotFoundError(f"Material {name!r} not found")
        return mat, mat.name
    if target_type == "scene":
        return bpy.context.scene, bpy.context.scene.name
    if target_type == "world":
        world = bpy.context.scene.world
        if world is None:
            raise InvalidInputError("The scene has no world")
        return world, world.name
    raise InvalidInputError(
        f"targetType must be object_data, material, scene or world (got {target_type!r})"
    )


@handler("POST", "/keyframe/datablock")
def keyframe_datablock(body: dict[str, Any]) -> dict[str, Any]:
    """Keyframe a property on a non-object datablock (Phase 9).

    Body: {targetType, objectName?|materialName?, dataPath, frame, arrayIndex?}
    The data path is resolved against the datablock BEFORE keying —
    an unresolvable path is rejected with the reason, never keyed
    blind. Examples: light energy (object_data, 'energy'), camera
    data ('lens'), scene ('camera' is not animatable — use render or
    object paths), world ('color' via node inputs is the node-input
    tool's job; plain world props work here).
    """
    datablock, label = _resolve_datablock(body)
    data_path = body.get("dataPath")
    frame = _check_frame(body.get("frame"))
    if not data_path:
        raise InvalidInputError("dataPath is required")
    array_index = body.get("arrayIndex", -1)
    try:
        datablock.path_resolve(data_path)
    except Exception as exc:  # noqa: BLE001 — surface the reason
        raise InvalidInputError(
            f"dataPath {data_path!r} does not resolve on {label}: {exc}"
        ) from exc
    with composite_undo(f"keyframe_datablock:{label}/{data_path}@{frame}"):
        ok = datablock.keyframe_insert(data_path=data_path, frame=frame, index=array_index)
    if not ok:
        raise InvalidInputError(
            f"keyframe_insert on {label} path {data_path!r} returned False "
            "(property may not be animatable)"
        )
    action = None
    if datablock.animation_data and datablock.animation_data.action:
        action = datablock.animation_data.action.name
    return {
        "ok": True,
        "data": {
            "target": label,
            "dataPath": data_path,
            "frame": frame,
            "arrayIndex": array_index,
            "actionName": action,
        },
    }


@handler("POST", "/keyframe/material_node_input")
def keyframe_material_node_input(body: dict[str, Any]) -> dict[str, Any]:
    """Keyframe a shader node's input value on a material (Phase 9).

    Body: {materialName, nodeName, socketName, frame, value?}
    The key lands on the node TREE's animation data (Blender routes
    it there; the material itself gets no action) — the response
    reports the tree action name so the caller can find it. With
    `value`, the socket is set first, then keyed.
    """
    import bpy  # type: ignore

    name = body.get("materialName")
    mat = bpy.data.materials.get(name) if name else None
    if mat is None:
        raise ObjectNotFoundError(f"Material {name!r} not found")
    if not mat.use_nodes or mat.node_tree is None:
        raise InvalidInputError(f"Material {name!r} has no node tree")
    node = mat.node_tree.nodes.get(body.get("nodeName") or "")
    if node is None:
        raise InvalidInputError(f"Material {name!r} has no node {body.get('nodeName')!r}")
    socket = node.inputs.get(body.get("socketName") or "")
    if socket is None:
        available = [s.name for s in node.inputs]
        raise InvalidInputError(
            f"Node {node.name!r} has no input {body.get('socketName')!r}. Available: {available}"
        )
    if not hasattr(socket, "default_value"):
        raise InvalidInputError(f"Socket {socket.name!r} has no default value to keyframe")
    frame = _check_frame(body.get("frame"))
    value = body.get("value")
    if value is not None:
        if isinstance(value, (int, float)) and not math.isfinite(value):
            raise InvalidInputError("value must be finite")
        if isinstance(value, list) and any(
            not isinstance(v, (int, float)) or not math.isfinite(v) for v in value
        ):
            raise InvalidInputError("value components must be finite numbers")
    with composite_undo(f"keyframe_material_node_input:{mat.name}/{node.name}/{socket.name}@{frame}"):
        if value is not None:
            socket.default_value = value
        ok = socket.keyframe_insert("default_value", frame=frame)
    if not ok:
        raise InvalidInputError(f"keyframe_insert on socket {socket.name!r} returned False")
    tree_action = None
    tree_data = mat.node_tree.animation_data
    if tree_data and tree_data.action:
        tree_action = tree_data.action.name
    return {
        "ok": True,
        "data": {
            "materialName": mat.name,
            "nodeName": node.name,
            "socketName": socket.name,
            "frame": frame,
            "nodeTreeActionName": tree_action,
        },
        "refs": {"materialName": mat.name},
    }


def _action_fcurves(action) -> list:
    """Every fcurve of an action, on either action system.

    Blender 4.4+ replaced the flat action model with layered
    actions: fcurves live in channel bags under
    layers -> strips -> channelbags, and the legacy
    ``action.fcurves`` attribute no longer exists. Older Blenders
    expose ``action.fcurves`` directly and have no ``layers``.
    Detection is by capability (attribute presence), never by
    version number. If a layered action yields no fcurves but a
    legacy collection is still present (transitional builds), the
    legacy collection wins.
    """
    layers = getattr(action, "layers", None)
    if layers is not None:
        fcurves: list = []
        for layer in layers:
            for strip in layer.strips:
                bags = getattr(strip, "channelbags", None)
                if bags is None:
                    continue
                for bag in bags:
                    fcurves.extend(bag.fcurves)
        if fcurves:
            return fcurves
    legacy = getattr(action, "fcurves", None)
    return list(legacy) if legacy is not None else []


def _owner_fcurves(action, anim_data) -> list:
    """The fcurves that belong to one animated owner.

    On the layered system an action can hold channel bags for
    several slots; the owner's share is the bag bound to its
    ``action_slot``. Owners without a slot (and every owner on the
    legacy system) see the whole action.
    """
    slot = getattr(anim_data, "action_slot", None)
    layers = getattr(action, "layers", None)
    if slot is None or layers is None:
        return _action_fcurves(action)
    fcurves: list = []
    for layer in layers:
        for strip in layer.strips:
            bag = None
            getter = getattr(strip, "channelbag", None)
            if callable(getter):
                try:
                    bag = getter(slot)
                except Exception:  # noqa: BLE001 — fall back to scan
                    bag = None
            if bag is None:
                for candidate in getattr(strip, "channelbags", []):
                    if getattr(candidate, "slot", None) == slot:
                        bag = candidate
                        break
            if bag is not None:
                fcurves.extend(bag.fcurves)
    return fcurves


def _fcurves_span(fcurves) -> tuple[float | None, float | None]:
    frames: list[float] = []
    for fcurve in fcurves:
        for point in fcurve.keyframe_points:
            frames.append(point.co.x)
    if not frames:
        return None, None
    return min(frames), max(frames)


def _action_span(action) -> tuple[float | None, float | None]:
    return _fcurves_span(_action_fcurves(action))


@handler("POST", "/animation/inspect")
def animation_inspect(body: dict[str, Any]) -> dict[str, Any]:
    """Scene-level animation map (Phase 9). Read-only.

    Reports the frame state, every object/datablock in the scene
    with animation (action, fcurve count, keyframe span, NLA), and
    every action in the file with its span and user count.
    """
    import bpy  # type: ignore

    scene = bpy.context.scene
    animated: list[dict[str, Any]] = []

    def _describe(owner_label: str, anim_data) -> dict[str, Any] | None:
        if anim_data is None:
            return None
        entry: dict[str, Any] = {"owner": owner_label, "actionName": None, "fcurves": 0, "span": None}
        if anim_data.action:
            entry["actionName"] = anim_data.action.name
            owner_fcurves = _owner_fcurves(anim_data.action, anim_data)
            entry["fcurves"] = len(owner_fcurves)
            start, end = _fcurves_span(owner_fcurves)
            entry["span"] = [start, end] if start is not None else None
        entry["nlaTracks"] = len(anim_data.nla_tracks)
        entry["nlaStrips"] = sum(len(t.strips) for t in anim_data.nla_tracks)
        if entry["actionName"] is None and entry["nlaStrips"] == 0:
            return None
        return entry

    for obj in scene.objects:
        entry = _describe(obj.name, obj.animation_data)
        if entry:
            animated.append(entry)
        if obj.data is not None and hasattr(obj.data, "animation_data"):
            data_entry = _describe(f"{obj.name}.data", obj.data.animation_data)
            if data_entry:
                animated.append(data_entry)
    for mat in bpy.data.materials:
        if mat.use_nodes and mat.node_tree is not None:
            entry = _describe(f"{mat.name} (node tree)", mat.node_tree.animation_data)
            if entry:
                animated.append(entry)

    actions = []
    for action in bpy.data.actions:
        all_fcurves = _action_fcurves(action)
        start, end = _fcurves_span(all_fcurves)
        actions.append({
            "name": action.name,
            "users": action.users,
            "fcurves": len(all_fcurves),
            "span": [start, end] if start is not None else None,
        })
    return {
        "ok": True,
        "data": {
            "sceneName": scene.name,
            "frameCurrent": scene.frame_current,
            "frameStart": scene.frame_start,
            "frameEnd": scene.frame_end,
            "fps": scene.render.fps,
            "animatedOwners": animated,
            "actions": actions,
        },
    }
