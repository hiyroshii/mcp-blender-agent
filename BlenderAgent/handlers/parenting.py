"""Parenting, origins/pivots and hierarchy inspection (Phase 6).

The grimoire battery (4.3) needed 92 MCP calls of "pivot dance" —
shifting locations, applying transforms, restoring positions — to
put each cover part's origin on the hinge, because the MCP had no
parenting and no set-origin. These handlers provide both directly:

- /object/set_parent     — parent, keeping the world transform.
- /object/clear_parent   — unparent, keeping the world transform.
- /object/set_origin     — move an object's origin to a world point,
                           its bounds center, its geometry center or
                           the world origin, without moving geometry.
- /object/create_pivot   — create an EMPTY at a point and parent
                           objects to it (the hinge pattern).
- /object/align_origins  — set many objects' origins to one point.
- /object/hierarchy      — read-only tree + transform-chain report.

set_origin uses the matrix identity v' = M'^-1 · M · v on the data
block, so geometry stays exactly in place in world space. It
supports unparented objects; for parented objects it raises a clear
error (clear the parent first) instead of corrupting the chain.
"""

from __future__ import annotations

from typing import Any

from ..helpers import InvalidInputError, ObjectNotFoundError, composite_undo, get_object
from ..server import handler


def _require(body: dict[str, Any], key: str = "objectName"):
    obj = get_object(body.get(key))
    if obj is None:
        raise ObjectNotFoundError(f"Object {body.get(key)!r} not found")
    return obj


# Phase 6.1: numeric tolerance for world-matrix preservation checks.
WORLD_TOLERANCE = 1e-4


def _max_matrix_diff(a, b) -> float:
    return max(abs(a[r][c] - b[r][c]) for r in range(4) for c in range(4))


def _require_invertible(matrix, what: str) -> None:
    """Reject singular transforms explicitly (Phase 6.1)."""
    if abs(matrix.to_3x3().determinant()) < 1e-12:
        raise InvalidInputError(
            f"{what} is singular (zero scale on some axis) and cannot be inverted; "
            "fix the scale before this operation."
        )


def _require_finite(values, what: str) -> None:
    import math

    for v in values:
        if not isinstance(v, (int, float)) or isinstance(v, bool) or not math.isfinite(v):
            raise InvalidInputError(f"{what} must contain only finite numbers (got {v!r})")


def _set_parent(obj, parent, keep_world: bool) -> None:
    import mathutils  # type: ignore

    # Cycle check: the new parent must not be the object itself or
    # one of its descendants.
    node = parent
    while node is not None:
        if node == obj:
            raise InvalidInputError(
                f"Parenting {obj.name!r} to {parent.name!r} would create a cycle"
            )
        node = node.parent

    world = obj.matrix_world.copy()
    if keep_world:
        # matrix_world = parent_mw · mpi · matrix_basis, so with mpi
        # at identity the basis must become P^-1 · W. (Setting mpi =
        # P^-1 · W instead — the recipe that circulates online —
        # applies the basis twice and moves the object; verified
        # empirically against Blender 4.2.)
        #
        # Phase 6.1: simulate before committing. A basis is only
        # location/rotation/scale, so when the combination induces
        # shear (non-uniform parent scale + rotated child) the world
        # transform CANNOT be represented exactly — reject instead
        # of silently moving the object.
        parent_world = parent.matrix_world.copy()
        _require_invertible(parent_world, f"Parent {parent.name!r} world matrix")
        candidate = parent_world.inverted() @ world
        loc, quat, scale = candidate.decompose()
        recomposed = parent_world @ mathutils.Matrix.LocRotScale(loc, quat, scale)
        error = _max_matrix_diff(recomposed, world)
        if error > WORLD_TOLERANCE:
            raise InvalidInputError(
                f"keepWorldTransform cannot preserve {obj.name!r} exactly under "
                f"{parent.name!r}: the combination induces shear (world error "
                f"{error:.4f} > {WORLD_TOLERANCE}). Parent to an unscaled or "
                "uniformly scaled object, or apply the parent's scale first."
            )
        obj.parent = parent
        obj.matrix_parent_inverse = mathutils.Matrix.Identity(4)
        obj.matrix_basis = candidate
    else:
        obj.parent = parent
        obj.matrix_parent_inverse = mathutils.Matrix.Identity(4)


@handler("POST", "/object/set_parent")
def object_set_parent(body: dict[str, Any]) -> dict[str, Any]:
    """Parent one object to another.

    Body: {objectName, parentName, keepWorldTransform?: bool (default true)}
    """
    obj = _require(body, "objectName")
    parent = _require(body, "parentName")
    keep = bool(body.get("keepWorldTransform", True))
    with composite_undo(f"object_set_parent:{obj.name}->{parent.name}"):
        _set_parent(obj, parent, keep)
    return {
        "ok": True,
        "data": {
            "objectName": obj.name,
            "parentName": parent.name,
            "keepWorldTransform": keep,
            "location": list(obj.location),
        },
        "refs": {"objectName": obj.name, "parentName": parent.name},
    }


@handler("POST", "/object/clear_parent")
def object_clear_parent(body: dict[str, Any]) -> dict[str, Any]:
    """Remove an object's parent. Body: {objectName, keepWorldTransform?}"""
    import mathutils  # type: ignore

    obj = _require(body, "objectName")
    keep = bool(body.get("keepWorldTransform", True))
    with composite_undo(f"object_clear_parent:{obj.name}"):
        world = obj.matrix_world.copy()
        obj.parent = None
        obj.matrix_parent_inverse = mathutils.Matrix.Identity(4)
        if keep:
            obj.matrix_basis = world
    return {
        "ok": True,
        "data": {"objectName": obj.name, "parentName": None, "location": list(obj.location)},
        "refs": {"objectName": obj.name},
    }


def _set_origin_world(obj, target_world) -> None:
    """Move obj's origin to the world point, geometry stays in place."""
    import mathutils  # type: ignore

    if obj.parent is not None:
        raise InvalidInputError(
            f"Object {obj.name!r} has a parent ({obj.parent.name!r}); "
            "set_origin needs an unparented object — clear the parent first."
        )
    if not hasattr(obj.data, "transform"):
        raise InvalidInputError(f"Object {obj.name!r} of type {obj.type} has no transformable data")
    # Phase 6.1 guards — reject rather than corrupt silently:
    _require_finite(list(target_world), "target point")
    users = getattr(obj.data, "users", 1)
    if users > 1:
        raise InvalidInputError(
            f"Object {obj.name!r} shares its data with {users - 1} other object(s); "
            "moving the origin would move their geometry too. Make the data "
            "single-user first."
        )
    current = obj.matrix_world.copy()
    _require_invertible(current, f"Object {obj.name!r} world matrix")
    target = mathutils.Matrix(current)
    target.translation = mathutils.Vector(target_world)
    compensation = target.inverted() @ current
    obj.data.transform(compensation)
    obj.matrix_world = target
    if hasattr(obj.data, "update"):
        obj.data.update()


def _world_bbox(obj) -> list[float] | None:
    """[minx, miny, minz, maxx, maxy, maxz] of the object's bound box in world."""
    import mathutils  # type: ignore

    try:
        corners = [obj.matrix_world @ mathutils.Vector(c) for c in obj.bound_box]
    except Exception:  # noqa: BLE001 — objects without bound_box (EMPTY)
        return None
    if not corners:
        return None
    return [
        min(c.x for c in corners), min(c.y for c in corners), min(c.z for c in corners),
        max(c.x for c in corners), max(c.y for c in corners), max(c.z for c in corners),
    ]


def _base_world_bbox(obj) -> list[float] | None:
    """World bbox of the BASE geometry.

    Phase 6.1: Object.bound_box cannot be trusted for this once
    modifiers exist (with a MIRROR present it reported the mirrored
    extent), so for meshes the bounds are computed from the actual
    base vertices. Non-mesh data falls back to bound_box.
    """
    import mathutils  # type: ignore

    if obj.type == "MESH":
        if not obj.data.vertices:
            return None
        xs: list[float] = []
        ys: list[float] = []
        zs: list[float] = []
        mw = obj.matrix_world
        for v in obj.data.vertices:
            w = mw @ v.co
            xs.append(w.x)
            ys.append(w.y)
            zs.append(w.z)
        return [min(xs), min(ys), min(zs), max(xs), max(ys), max(zs)]
    return _world_bbox(obj)


def _evaluated_world_bbox(obj) -> list[float] | None:
    """World bbox of the depsgraph-evaluated object (modifiers applied)."""
    import bpy  # type: ignore
    import mathutils  # type: ignore

    if obj.type not in {"MESH", "CURVE", "FONT"}:
        return None
    depsgraph = bpy.context.evaluated_depsgraph_get()
    evaluated = obj.evaluated_get(depsgraph)
    corners = [evaluated.matrix_world @ mathutils.Vector(c) for c in evaluated.bound_box]
    if not corners:
        return None
    return [
        min(c.x for c in corners), min(c.y for c in corners), min(c.z for c in corners),
        max(c.x for c in corners), max(c.y for c in corners), max(c.z for c in corners),
    ]


def _bbox_preserved(before: list[float] | None, after: list[float] | None) -> bool | None:
    if before is None or after is None:
        return None
    return all(abs(a - b) <= 1e-4 for a, b in zip(before, after))


@handler("POST", "/object/set_origin")
def object_set_origin(body: dict[str, Any]) -> dict[str, Any]:
    """Move an object's origin without moving its geometry.

    Body: {objectName, mode: 'point'|'world_origin'|'bounds_center'|'geometry_center',
           point?: [x,y,z] (world, for mode 'point')}
    """
    import mathutils  # type: ignore

    obj = _require(body, "objectName")
    mode = (body.get("mode") or "point").lower()
    if mode == "point":
        point = body.get("point")
        if not point or len(point) != 3:
            raise InvalidInputError("mode 'point' requires point [x, y, z] (world space)")
        target = [float(point[0]), float(point[1]), float(point[2])]
    elif mode == "world_origin":
        target = [0.0, 0.0, 0.0]
    elif mode == "bounds_center":
        corners = [obj.matrix_world @ mathutils.Vector(c) for c in obj.bound_box]
        target = [
            (min(c.x for c in corners) + max(c.x for c in corners)) / 2,
            (min(c.y for c in corners) + max(c.y for c in corners)) / 2,
            (min(c.z for c in corners) + max(c.z for c in corners)) / 2,
        ]
    elif mode == "geometry_center":
        if obj.type != "MESH" or not obj.data.vertices:
            raise InvalidInputError("geometry_center needs a MESH with vertices")
        acc = mathutils.Vector((0.0, 0.0, 0.0))
        for v in obj.data.vertices:
            acc += obj.matrix_world @ v.co
        mean = acc / len(obj.data.vertices)
        target = [mean.x, mean.y, mean.z]
    else:
        raise InvalidInputError(f"Unknown mode {mode!r}")

    # Phase 6.1: distinguish base-geometry preservation from
    # evaluated-geometry preservation. Origin-dependent modifiers
    # (MIRROR above all) legitimately re-evaluate around the new
    # origin; the caller must SEE that instead of assuming both held.
    base_before = _base_world_bbox(obj)
    eval_before = _evaluated_world_bbox(obj)
    with composite_undo(f"object_set_origin:{obj.name}:{mode}"):
        _set_origin_world(obj, target)
    import bpy  # type: ignore

    bpy.context.view_layer.update()
    base_preserved = _bbox_preserved(base_before, _base_world_bbox(obj))
    eval_preserved = _bbox_preserved(eval_before, _evaluated_world_bbox(obj))
    warnings: list[str] = []
    if eval_preserved is False:
        warnings.append(
            "Evaluated geometry changed although the base geometry was preserved: "
            "an origin-dependent modifier (e.g. MIRROR) re-evaluates around the new origin."
        )
    origin = obj.matrix_world.translation
    return {
        "ok": True,
        "data": {
            "objectName": obj.name,
            "mode": mode,
            "originWorld": [origin.x, origin.y, origin.z],
            "location": list(obj.location),
            "baseGeometryPreserved": base_preserved,
            "evaluatedGeometryPreserved": eval_preserved,
        },
        "refs": {"objectName": obj.name},
        "warnings": warnings,
    }


@handler("POST", "/object/create_pivot")
def object_create_pivot(body: dict[str, Any]) -> dict[str, Any]:
    """Create an EMPTY at a world point and parent objects to it.

    Body: {name, location: [x,y,z], objectNames?: [str, ...],
           keepWorldTransform?: bool (default true)}
    This is the hinge pattern: parts keep their world placement and
    rotate around the pivot's origin.
    """
    import bpy  # type: ignore

    name = body.get("name") or "Pivot"
    location = body.get("location")
    if not location or len(location) != 3:
        raise InvalidInputError("location [x, y, z] is required")
    _require_finite(list(location), "location")
    keep = bool(body.get("keepWorldTransform", True))
    children = [get_object(n) for n in body.get("objectNames", [])]
    missing = [n for n, o in zip(body.get("objectNames", []), children) if o is None]
    if missing:
        raise ObjectNotFoundError(f"Objects not found: {missing}")

    with composite_undo(f"object_create_pivot:{name}"):
        pivot = bpy.data.objects.new(name, None)
        bpy.context.scene.collection.objects.link(pivot)
        pivot.empty_display_type = "PLAIN_AXES"
        pivot.location = (float(location[0]), float(location[1]), float(location[2]))
        # Ensure the pivot's world matrix is current before parenting.
        bpy.context.view_layer.update()
        parented = []
        for child in children:
            _set_parent(child, pivot, keep)
            parented.append(child.name)

    return {
        "ok": True,
        "data": {"objectName": pivot.name, "location": list(pivot.location), "parented": parented},
        "refs": {"objectName": pivot.name},
    }


@handler("POST", "/object/align_origins")
def object_align_origins(body: dict[str, Any]) -> dict[str, Any]:
    """Set several objects' origins to one shared world point.

    Body: {objectNames: [str, ...], point: [x,y,z]}
    Geometry does not move; afterwards all listed objects rotate
    around the same pivot point.
    """
    point = body.get("point")
    if not point or len(point) != 3:
        raise InvalidInputError("point [x, y, z] (world) is required")
    names = body.get("objectNames") or []
    if not names:
        raise InvalidInputError("objectNames must be a non-empty list")
    objs = []
    for n in names:
        obj = get_object(n)
        if obj is None:
            raise ObjectNotFoundError(f"Object {n!r} not found")
        objs.append(obj)
    target = [float(point[0]), float(point[1]), float(point[2])]
    with composite_undo(f"object_align_origins:{len(objs)}"):
        for obj in objs:
            _set_origin_world(obj, target)
    return {
        "ok": True,
        "data": {"aligned": [o.name for o in objs], "originWorld": target},
        "refs": {"objectName": objs[0].name},
    }


@handler("POST", "/object/hierarchy")
def object_hierarchy(body: dict[str, Any]) -> dict[str, Any]:
    """Read-only hierarchy tree + transform chains.

    Body: {rootName?: str} — omit for every root object in the scene.
    Each node reports local transform and world origin, so chains can
    be validated before animating.
    """
    import bpy  # type: ignore

    def node(obj, depth: int) -> dict[str, Any]:
        origin = obj.matrix_world.translation
        return {
            "name": obj.name,
            "type": obj.type,
            "depth": depth,
            "location": list(obj.location),
            "rotationEuler": list(obj.rotation_euler),
            "scale": list(obj.scale),
            "originWorld": [origin.x, origin.y, origin.z],
            "children": [node(c, depth + 1) for c in obj.children],
        }

    root_name = body.get("rootName")
    if root_name:
        root = get_object(root_name)
        if root is None:
            raise ObjectNotFoundError(f"Object {root_name!r} not found")
        roots = [root]
    else:
        roots = [o for o in bpy.data.objects if o.parent is None]
    return {
        "ok": True,
        "data": {"roots": [node(r, 0) for r in roots], "objectCount": len(bpy.data.objects)},
    }
