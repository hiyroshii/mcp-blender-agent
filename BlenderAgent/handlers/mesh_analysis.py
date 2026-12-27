"""Mesh analysis and explicit vertex editing (Phase 5).

Adds the read/verify layer the artistic batteries lacked:
- /mesh/inspect        — topology, manifoldness, degenerate faces,
                         loose parts, face-type histogram, bounds,
                         center, dimensions and signed volume.
- /mesh/select_vertices — vertex indices by region/criteria (bbox,
                         height, radius, normal), read-only.
- /mesh/move_vertices  — move explicit vertex indices by an offset,
                         with caps, validation and dry-run.

All bmesh work happens on a scratch copy; inspect/select never
mutate the mesh.
"""

from __future__ import annotations

from typing import Any

from ..helpers import InvalidInputError, ObjectNotFoundError, composite_undo, get_object
from ..server import handler

MAX_RETURNED_INDICES = 5000
MAX_MOVED_VERTICES = 20000


def _mesh_object(body: dict[str, Any]):
    obj = get_object(body.get("objectName"))
    if obj is None:
        raise ObjectNotFoundError(f"Object {body.get('objectName')!r} not found")
    if obj.type != "MESH":
        raise InvalidInputError(f"Object {obj.name!r} is a {obj.type}, not a MESH")
    return obj


def _bbox(points: list[tuple[float, float, float]]) -> dict[str, Any]:
    xs = [p[0] for p in points]
    ys = [p[1] for p in points]
    zs = [p[2] for p in points]
    return {
        "min": [min(xs), min(ys), min(zs)],
        "max": [max(xs), max(ys), max(zs)],
        "center": [(min(xs) + max(xs)) / 2, (min(ys) + max(ys)) / 2, (min(zs) + max(zs)) / 2],
        "size": [max(xs) - min(xs), max(ys) - min(ys), max(zs) - min(zs)],
    }


@handler("POST", "/mesh/inspect")
def mesh_inspect(body: dict[str, Any]) -> dict[str, Any]:
    """Deep read-only topology report for a mesh object."""
    import bmesh  # type: ignore
    import bpy  # type: ignore

    obj = _mesh_object(body)
    bm = bmesh.new()
    try:
        bm.from_mesh(obj.data)
        bm.verts.ensure_lookup_table()
        bm.edges.ensure_lookup_table()
        bm.faces.ensure_lookup_table()

        face_types = {"triangles": 0, "quads": 0, "ngons": 0}
        degenerate = 0
        for face in bm.faces:
            n = len(face.verts)
            if n == 3:
                face_types["triangles"] += 1
            elif n == 4:
                face_types["quads"] += 1
            else:
                face_types["ngons"] += 1
            if face.calc_area() < 1e-12:
                degenerate += 1

        non_manifold = sum(1 for e in bm.edges if not e.is_manifold)
        wire_edges = sum(1 for e in bm.edges if len(e.link_faces) == 0)

        # Loose parts: connected components over edge adjacency.
        unseen = set(bm.verts)
        parts = 0
        while unseen:
            parts += 1
            stack = [next(iter(unseen))]
            while stack:
                v = stack.pop()
                if v not in unseen:
                    continue
                unseen.discard(v)
                for e in v.link_edges:
                    other = e.other_vert(v)
                    if other in unseen:
                        stack.append(other)

        signed_volume = 0.0
        try:
            signed_volume = float(bm.calc_volume(signed=True))
        except Exception:  # noqa: BLE001 — open meshes may refuse
            signed_volume = 0.0

        world_corners = [obj.matrix_world @ __import__("mathutils").Vector(corner) for corner in obj.bound_box]
        world_points = [(c.x, c.y, c.z) for c in world_corners]
        local_points = [(v.co.x, v.co.y, v.co.z) for v in bm.verts]
    finally:
        bm.free()

    is_closed = non_manifold == 0 and wire_edges == 0 and len(obj.data.polygons) > 0
    return {
        "ok": True,
        "data": {
            "objectName": obj.name,
            "vertices": len(obj.data.vertices),
            "edges": len(obj.data.edges),
            "faces": len(obj.data.polygons),
            "faceTypes": face_types,
            "nonManifoldEdges": non_manifold,
            "wireEdges": wire_edges,
            "degenerateFaces": degenerate,
            "looseParts": parts,
            "isClosed": is_closed,
            "signedVolume": signed_volume,
            "volume": abs(signed_volume),
            "normalsFlippedLikely": bool(is_closed and signed_volume < 0),
            "boundingBoxWorld": _bbox(world_points),
            "boundingBoxLocal": _bbox(local_points) if local_points else None,
            "dimensions": list(obj.dimensions),
        },
        "refs": {"objectName": obj.name},
    }


@handler("POST", "/mesh/select_vertices")
def mesh_select_vertices(body: dict[str, Any]) -> dict[str, Any]:
    """Return indices of vertices matching a region/criterion.

    Body: {objectName, mode: 'bbox'|'height'|'radius'|'normal',
           min?, max?, axis?, center?, radius?, direction?, minDot?,
           space?: 'local'|'world'}
    Read-only: nothing is selected or mutated in the scene.
    """
    import mathutils  # type: ignore

    obj = _mesh_object(body)
    mode = (body.get("mode") or "bbox").lower()
    space = (body.get("space") or "local").lower()
    mesh = obj.data
    mw = obj.matrix_world

    def point(v) -> tuple[float, float, float]:
        co = mw @ v.co if space == "world" else v.co
        return (co.x, co.y, co.z)

    import math

    def _finite3(values: Any, what: str) -> None:
        if not values or len(values) != 3 or any(
            not isinstance(v, (int, float)) or isinstance(v, bool) or not math.isfinite(v) for v in values
        ):
            raise InvalidInputError(f"{what} must be [x, y, z] of finite numbers")

    indices: list[int] = []
    if mode == "bbox":
        lo = body.get("min")
        hi = body.get("max")
        if not lo or not hi:
            raise InvalidInputError("bbox mode requires min and max [x,y,z]")
        _finite3(lo, "min")
        _finite3(hi, "max")
        for v in mesh.vertices:
            p = point(v)
            if lo[0] <= p[0] <= hi[0] and lo[1] <= p[1] <= hi[1] and lo[2] <= p[2] <= hi[2]:
                indices.append(v.index)
    elif mode == "height":
        axis = {"x": 0, "y": 1, "z": 2}.get((body.get("axis") or "z").lower())
        if axis is None:
            raise InvalidInputError("axis must be x, y or z")
        lo = body.get("minValue")
        hi = body.get("maxValue")
        for label, bound in (("minValue", lo), ("maxValue", hi)):
            if bound is not None and (not isinstance(bound, (int, float)) or isinstance(bound, bool) or not math.isfinite(bound)):
                raise InvalidInputError(f"{label} must be a finite number")
        for v in mesh.vertices:
            value = point(v)[axis]
            if (lo is None or value >= lo) and (hi is None or value <= hi):
                indices.append(v.index)
    elif mode == "radius":
        center = body.get("center")
        radius = body.get("radius")
        if center is None or radius is None:
            raise InvalidInputError("radius mode requires center [x,y,z] and radius")
        _finite3(center, "center")
        if not isinstance(radius, (int, float)) or isinstance(radius, bool) or not math.isfinite(radius) or radius <= 0:
            raise InvalidInputError("radius must be a positive finite number")
        c = mathutils.Vector(center)
        r2 = float(radius) ** 2
        for v in mesh.vertices:
            p = mathutils.Vector(point(v))
            if (p - c).length_squared <= r2:
                indices.append(v.index)
    elif mode == "normal":
        direction = body.get("direction")
        if not direction:
            raise InvalidInputError("normal mode requires direction [x,y,z]")
        _finite3(direction, "direction")
        d = mathutils.Vector(direction)
        if d.length == 0:
            raise InvalidInputError("direction must be non-zero")
        d.normalize()
        min_dot = float(body.get("minDot", 0.9))
        normal_matrix = mw.to_3x3().inverted().transposed() if space == "world" else None
        for v in mesh.vertices:
            n = v.normal
            if normal_matrix is not None:
                n = (normal_matrix @ n).normalized()
            if n.dot(d) >= min_dot:
                indices.append(v.index)
    else:
        raise InvalidInputError(f"Unknown mode {mode!r}; use bbox, height, radius or normal")

    total = len(indices)
    truncated = total > MAX_RETURNED_INDICES
    return {
        "ok": True,
        "data": {
            "objectName": obj.name,
            "mode": mode,
            "count": total,
            "indices": indices[:MAX_RETURNED_INDICES],
            "truncated": truncated,
        },
        "refs": {"objectName": obj.name},
        "warnings": [f"Index list truncated at {MAX_RETURNED_INDICES} of {total}."] if truncated else [],
    }


@handler("POST", "/mesh/move_vertices")
def mesh_move_vertices(body: dict[str, Any]) -> dict[str, Any]:
    """Move explicit vertex indices by a local-space offset.

    Body: {objectName, indices: [int, ...], offset: [x,y,z], dryRun?}
    Validates type, range and count before touching anything; a
    dry run reports the resulting bounds without mutating.
    """
    obj = _mesh_object(body)
    indices = body.get("indices")
    offset = body.get("offset")
    if not isinstance(indices, list) or not indices:
        raise InvalidInputError("indices must be a non-empty list of vertex indices")
    if not offset or len(offset) != 3:
        raise InvalidInputError("offset must be [x, y, z]")
    # Phase 6.1 validation — everything is checked BEFORE any vertex
    # moves, so a rejected call is atomic (nothing is half-moved).
    import math

    for component in offset:
        if not isinstance(component, (int, float)) or isinstance(component, bool) or not math.isfinite(component):
            raise InvalidInputError(f"offset components must be finite numbers (got {component!r})")
    bad_types = [i for i in indices if type(i) is not int]
    if bad_types:
        raise InvalidInputError(f"indices must be integers (got {bad_types[:5]})")
    # Duplicate indices are de-duplicated (order preserved): moving a
    # vertex twice by the same offset is never the caller's intent.
    indices = list(dict.fromkeys(indices))
    if len(indices) > MAX_MOVED_VERTICES:
        raise InvalidInputError(f"At most {MAX_MOVED_VERTICES} vertices per call (got {len(indices)})")
    mesh = obj.data
    count = len(mesh.vertices)
    bad = [i for i in indices if i < 0 or i >= count]
    if bad:
        raise InvalidInputError(f"Vertex indices out of range [0, {count}): {bad[:5]}")

    ox, oy, oz = (float(offset[0]), float(offset[1]), float(offset[2]))
    before = [(v.co.x, v.co.y, v.co.z) for v in mesh.vertices]
    after = list(before)
    for i in indices:
        x, y, z = after[i]
        after[i] = (x + ox, y + oy, z + oz)

    if body.get("dryRun"):
        return {
            "ok": True,
            "data": {
                "objectName": obj.name,
                "dryRun": True,
                "wouldMove": len(indices),
                "boundingBoxBefore": _bbox(before),
                "boundingBoxAfter": _bbox(after),
            },
            "refs": {"objectName": obj.name},
        }

    with composite_undo(f"mesh_move_vertices:{obj.name}:{len(indices)}"):
        for i in indices:
            v = mesh.vertices[i]
            v.co = (v.co.x + ox, v.co.y + oy, v.co.z + oz)
        mesh.update()

    return {
        "ok": True,
        "data": {
            "objectName": obj.name,
            "moved": len(indices),
            "boundingBoxBefore": _bbox(before),
            "boundingBoxAfter": _bbox(after),
        },
        "refs": {"objectName": obj.name},
    }
