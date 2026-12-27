"""Curve and text creation + conversion (Phase 5).

The grimoire battery (4.3) found no way to create text or curves —
inscriptions had to be faked with geometry. These handlers build
curve/font datablocks directly (no operators, no context juggling):

- /curve/create            — POLY or BEZIER spline through points.
- /text/create             — FONT curve object with body text.
- /object/convert_to_mesh  — evaluated conversion via the depsgraph
                             (works headless; replaces the source
                             object, keeping name and transform).
"""

from __future__ import annotations

from typing import Any

from ..helpers import InvalidInputError, ObjectNotFoundError, composite_undo, get_object
from ..server import handler


@handler("POST", "/curve/create")
def curve_create(body: dict[str, Any]) -> dict[str, Any]:
    """Create a curve object through the given points.

    Body: {name, points: [[x,y,z], ...] (>= 2), splineType?: 'POLY'|'BEZIER',
           bevelDepth?: float, bevelResolution?: int, closed?: bool,
           location?: [x,y,z]}
    """
    import bpy  # type: ignore

    name = body.get("name") or "Curve"
    points = body.get("points")
    if not isinstance(points, list) or len(points) < 2:
        raise InvalidInputError("points must be a list of at least 2 [x, y, z] entries")
    spline_type = (body.get("splineType") or "POLY").upper()
    if spline_type not in {"POLY", "BEZIER"}:
        raise InvalidInputError("splineType must be POLY or BEZIER")

    with composite_undo(f"curve_create:{name}"):
        curve = bpy.data.curves.new(name, "CURVE")
        curve.dimensions = "3D"
        curve.bevel_depth = float(body.get("bevelDepth", 0.0))
        curve.bevel_resolution = int(body.get("bevelResolution", 0))
        spline = curve.splines.new(spline_type)
        if spline_type == "POLY":
            spline.points.add(len(points) - 1)
            for i, p in enumerate(points):
                spline.points[i].co = (float(p[0]), float(p[1]), float(p[2]), 1.0)
        else:
            spline.bezier_points.add(len(points) - 1)
            for i, p in enumerate(points):
                bp = spline.bezier_points[i]
                bp.co = (float(p[0]), float(p[1]), float(p[2]))
                bp.handle_left_type = "AUTO"
                bp.handle_right_type = "AUTO"
        spline.use_cyclic_u = bool(body.get("closed", False))
        obj = bpy.data.objects.new(name, curve)
        bpy.context.scene.collection.objects.link(obj)
        if body.get("location"):
            loc = body["location"]
            obj.location = (float(loc[0]), float(loc[1]), float(loc[2]))

    return {
        "ok": True,
        "data": {"objectName": obj.name, "type": obj.type, "pointCount": len(points), "splineType": spline_type},
        "refs": {"objectName": obj.name},
    }


@handler("POST", "/text/create")
def text_create(body: dict[str, Any]) -> dict[str, Any]:
    """Create a text (FONT curve) object.

    Body: {name?, text, size?: float, alignX?: 'LEFT'|'CENTER'|'RIGHT'|'JUSTIFY',
           extrude?: float, location?: [x,y,z]}
    """
    import bpy  # type: ignore

    text = body.get("text")
    if not isinstance(text, str) or not text:
        raise InvalidInputError("text is required")
    name = body.get("name") or "Text"
    align = (body.get("alignX") or "LEFT").upper()
    if align not in {"LEFT", "CENTER", "RIGHT", "JUSTIFY"}:
        raise InvalidInputError("alignX must be LEFT, CENTER, RIGHT or JUSTIFY")

    with composite_undo(f"text_create:{name}"):
        curve = bpy.data.curves.new(name, "FONT")
        curve.body = text
        curve.size = float(body.get("size", 1.0))
        curve.align_x = align
        curve.extrude = float(body.get("extrude", 0.0))
        obj = bpy.data.objects.new(name, curve)
        bpy.context.scene.collection.objects.link(obj)
        if body.get("location"):
            loc = body["location"]
            obj.location = (float(loc[0]), float(loc[1]), float(loc[2]))

    return {
        "ok": True,
        "data": {"objectName": obj.name, "type": obj.type, "text": text},
        "refs": {"objectName": obj.name},
    }


@handler("POST", "/object/convert_to_mesh")
def object_convert_to_mesh(body: dict[str, Any]) -> dict[str, Any]:
    """Convert a CURVE/FONT object to a mesh via the evaluated depsgraph.

    The source object is replaced by a mesh object with the same name
    and transform; materials carry over. Works in background mode
    (no bpy.ops context needed).
    """
    import bpy  # type: ignore

    obj = get_object(body.get("objectName"))
    if obj is None:
        raise ObjectNotFoundError(f"Object {body.get('objectName')!r} not found")
    if obj.type == "MESH":
        raise InvalidInputError(f"Object {obj.name!r} is already a MESH")
    if obj.type not in {"CURVE", "FONT"}:
        raise InvalidInputError(f"Only CURVE/FONT objects convert to mesh (got {obj.type})")

    name = obj.name
    with composite_undo(f"object_convert_to_mesh:{name}"):
        depsgraph = bpy.context.evaluated_depsgraph_get()
        evaluated = obj.evaluated_get(depsgraph)
        mesh = bpy.data.meshes.new_from_object(evaluated)
        new_obj = bpy.data.objects.new(name, mesh)
        new_obj.matrix_world = obj.matrix_world.copy()
        for slot in obj.material_slots:
            if slot.material:
                mesh.materials.append(slot.material)
        collections = list(obj.users_collection)
        for col in collections:
            col.objects.link(new_obj)
        if not collections:
            bpy.context.scene.collection.objects.link(new_obj)
        bpy.data.objects.remove(obj, do_unlink=True)

    return {
        "ok": True,
        "data": {
            "objectName": new_obj.name,
            "type": new_obj.type,
            "vertices": len(mesh.vertices),
            "faces": len(mesh.polygons),
        },
        "refs": {"objectName": new_obj.name},
    }
