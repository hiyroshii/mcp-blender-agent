"""Weight inspection/editing and deformation validation (Phase 8).

Battery 4.2 found the rigging gap: parenting a mesh to an armature
created the modifier but NO weights, and nothing in the MCP could
read weights back. These handlers close the loop:

- /vertex_group/inspect_weights — per-group stats + a global audit
  (unweighted vertices, unnormalized sums, orphan groups, bones
  without groups). Read-only.
- /vertex_group/set_weights     — batch weight assignment with full
  pre-validation (nothing applies if any entry is invalid).
- /vertex_group/normalize_all   — normalize every vertex's weights,
  reporting the audit before and after.
- /vertex_group/transfer_weights — nearest-vertex weight transfer
  between meshes (KDTree; deterministic, headless-safe, no
  operators), for imported meshes and existing rigs.
- /armature/validate_deformation — pose bones, read the EVALUATED
  mesh, and measure what actually moved: static-but-weighted
  vertices, excessive displacement, NaNs. The pose is restored.

Weights are positional per vertex index, like mesh editing: after
topology changes, re-inspect instead of trusting old indices.
"""

from __future__ import annotations

import math
from typing import Any

from ..helpers import (
    InvalidInputError,
    ObjectNotFoundError,
    VertexGroupNotFoundError,
    composite_undo,
    get_object,
)
from ..server import handler

MAX_WEIGHT_ENTRIES = 20000
DEFAULT_TOLERANCE = 1e-3


def _mesh_object(body: dict[str, Any], key: str = "objectName"):
    obj = get_object(body.get(key))
    if obj is None:
        raise ObjectNotFoundError(f"Object {body.get(key)!r} not found")
    if obj.type != "MESH":
        raise InvalidInputError(f"Object {obj.name!r} type is {obj.type}, expected MESH")
    return obj


def _armature_for(obj, explicit: str | None):
    """Resolve the armature driving a mesh: explicit name, else the
    first Armature modifier's target."""
    import bpy  # type: ignore

    if explicit:
        arm = bpy.data.objects.get(explicit)
        if arm is None:
            raise ObjectNotFoundError(f"Armature object {explicit!r} not found")
        if arm.type != "ARMATURE":
            raise InvalidInputError(f"Object {explicit!r} type is {arm.type}, expected ARMATURE")
        return arm
    for mod in obj.modifiers:
        if mod.type == "ARMATURE" and mod.object is not None:
            return mod.object
    return None


def _weight_audit(obj, bone_names: set[str] | None, tolerance: float) -> dict[str, Any]:
    groups = list(obj.vertex_groups)
    per_group: dict[int, dict[str, Any]] = {
        vg.index: {"name": vg.name, "assignedVertices": 0, "weightSum": 0.0, "maxWeight": 0.0}
        for vg in groups
    }
    unweighted = 0
    zero_only = 0
    unnormalized = 0
    max_deviation = 0.0
    for vertex in obj.data.vertices:
        entries = [(g.group, g.weight) for g in vertex.groups]
        if not entries:
            unweighted += 1
            continue
        total = sum(w for _, w in entries)
        if total <= 0.0:
            zero_only += 1
            continue
        deviation = abs(total - 1.0)
        if deviation > tolerance:
            unnormalized += 1
            max_deviation = max(max_deviation, deviation)
        for group_index, weight in entries:
            if weight > 0:
                stats = per_group[group_index]
                stats["assignedVertices"] += 1
                stats["weightSum"] += weight
                stats["maxWeight"] = max(stats["maxWeight"], weight)
    group_list = []
    for vg in groups:
        stats = per_group[vg.index]
        count = stats["assignedVertices"]
        group_list.append({
            "name": vg.name,
            "assignedVertices": count,
            "meanWeight": (stats["weightSum"] / count) if count else 0.0,
            "maxWeight": stats["maxWeight"],
            "hasMatchingBone": (vg.name in bone_names) if bone_names is not None else None,
        })
    orphan_groups = (
        [g["name"] for g in group_list if g["hasMatchingBone"] is False]
        if bone_names is not None else []
    )
    group_names = {vg.name for vg in groups}
    bones_without_group = (
        sorted(bone_names - group_names) if bone_names is not None else []
    )
    return {
        "vertexCount": len(obj.data.vertices),
        "groups": group_list,
        "unweightedVertices": unweighted,
        "zeroWeightOnlyVertices": zero_only,
        "unnormalizedVertices": unnormalized,
        "maxNormalizationDeviation": max_deviation,
        "orphanGroups": orphan_groups,
        "bonesWithoutGroup": bones_without_group,
    }


@handler("POST", "/vertex_group/inspect_weights")
def vertex_group_inspect_weights(body: dict[str, Any]) -> dict[str, Any]:
    """Audit a mesh's weights. Body: {objectName, armatureName?, tolerance?}"""
    obj = _mesh_object(body)
    tolerance = float(body.get("tolerance", DEFAULT_TOLERANCE))
    arm = _armature_for(obj, body.get("armatureName"))
    bone_names = None
    if arm is not None:
        bone_names = {b.name for b in arm.data.bones if b.use_deform}
    audit = _weight_audit(obj, bone_names, tolerance)
    audit["objectName"] = obj.name
    audit["armatureName"] = arm.name if arm else None
    audit["tolerance"] = tolerance
    warnings: list[str] = []
    if audit["unweightedVertices"]:
        warnings.append(f"{audit['unweightedVertices']} vertices have no weights at all.")
    if audit["unnormalizedVertices"]:
        warnings.append(
            f"{audit['unnormalizedVertices']} vertices are not normalized "
            f"(max deviation {audit['maxNormalizationDeviation']:.4f})."
        )
    if audit["orphanGroups"]:
        warnings.append(f"Groups without a matching deform bone: {audit['orphanGroups']}")
    return {"ok": True, "data": audit, "refs": {"objectName": obj.name}, "warnings": warnings}


@handler("POST", "/vertex_group/set_weights")
def vertex_group_set_weights(body: dict[str, Any]) -> dict[str, Any]:
    """Batch-assign weights. Body: {objectName, mode?, entries: [{vertexIndex, groupName, weight}]}

    Everything is validated before anything is applied. Duplicate
    (vertex, group) entries keep the last value. Entries are applied
    grouped by (group, weight) so large batches stay fast.
    """
    obj = _mesh_object(body)
    mode = (body.get("mode") or "REPLACE").upper()
    if mode not in {"REPLACE", "ADD", "SUBTRACT"}:
        raise InvalidInputError(f"mode must be REPLACE, ADD or SUBTRACT (got {mode!r})")
    entries = body.get("entries")
    if not isinstance(entries, list) or not entries:
        raise InvalidInputError("entries must be a non-empty list")
    if len(entries) > MAX_WEIGHT_ENTRIES:
        raise InvalidInputError(f"At most {MAX_WEIGHT_ENTRIES} entries per call (got {len(entries)})")
    count = len(obj.data.vertices)
    deduped: dict[tuple[int, str], float] = {}
    for entry in entries:
        if not isinstance(entry, dict):
            raise InvalidInputError(f"each entry must be an object (got {entry!r})")
        index = entry.get("vertexIndex")
        group_name = entry.get("groupName")
        weight = entry.get("weight")
        if type(index) is not int or index < 0 or index >= count:
            raise InvalidInputError(f"vertexIndex out of range [0, {count}): {index!r}")
        if not group_name or obj.vertex_groups.get(group_name) is None:
            raise VertexGroupNotFoundError(f"{obj.name!r} has no vertex group {group_name!r}")
        if (
            not isinstance(weight, (int, float))
            or isinstance(weight, bool)
            or not math.isfinite(weight)
            or weight < 0.0
            or weight > 1.0
        ):
            raise InvalidInputError(f"weight must be a finite number in [0, 1] (got {weight!r})")
        deduped[(index, group_name)] = float(weight)

    by_group_weight: dict[tuple[str, float], list[int]] = {}
    for (index, group_name), weight in deduped.items():
        by_group_weight.setdefault((group_name, weight), []).append(index)
    with composite_undo(f"vertex_group_set_weights:{obj.name}:{len(deduped)}"):
        for (group_name, weight), indices in by_group_weight.items():
            obj.vertex_groups[group_name].add(indices, weight, mode)
    return {
        "ok": True,
        "data": {
            "objectName": obj.name,
            "appliedEntries": len(deduped),
            "mode": mode,
            "groupsTouched": sorted({g for g, _ in by_group_weight}),
        },
        "refs": {"objectName": obj.name},
    }


@handler("POST", "/vertex_group/normalize_all")
def vertex_group_normalize_all(body: dict[str, Any]) -> dict[str, Any]:
    """Normalize all vertex weights to sum 1. Body: {objectName, lockActive?}

    Reports the weight audit before and after so the effect is
    verifiable, per the Phase 6.1/7 pattern.
    """
    import bpy  # type: ignore

    from ..helpers import set_active_and_selected, with_3dview_context

    obj = _mesh_object(body)
    tolerance = float(body.get("tolerance", DEFAULT_TOLERANCE))
    arm = _armature_for(obj, body.get("armatureName"))
    bone_names = {b.name for b in arm.data.bones if b.use_deform} if arm else None
    before = _weight_audit(obj, bone_names, tolerance)
    with composite_undo(f"vertex_group_normalize_all:{obj.name}"):
        set_active_and_selected(obj)
        with with_3dview_context():
            bpy.ops.object.vertex_group_normalize_all(
                group_select_mode="ALL",
                lock_active=bool(body.get("lockActive", False)),
            )
    after = _weight_audit(obj, bone_names, tolerance)
    return {
        "ok": True,
        "data": {
            "objectName": obj.name,
            "unnormalizedBefore": before["unnormalizedVertices"],
            "unnormalizedAfter": after["unnormalizedVertices"],
            "unweightedVertices": after["unweightedVertices"],
        },
        "refs": {"objectName": obj.name},
    }


@handler("POST", "/vertex_group/transfer_weights")
def vertex_group_transfer_weights(body: dict[str, Any]) -> dict[str, Any]:
    """Copy weights from a source mesh to a target mesh by nearest vertex.

    Body: {sourceName, targetName, createGroups?: bool (default true)}
    Deterministic KDTree transfer — no operators, headless-safe.
    Nearest-VERTEX (not surface interpolation): on very different
    topologies, treat the result as a starting point and validate
    with inspect_weights + validate_deformation.
    """
    from mathutils import kdtree  # type: ignore

    source = _mesh_object(body, "sourceName")
    target = _mesh_object(body, "targetName")
    if not source.vertex_groups:
        raise InvalidInputError(f"Source {source.name!r} has no vertex groups")
    create_groups = bool(body.get("createGroups", True))

    source_groups = {vg.index: vg.name for vg in source.vertex_groups}
    missing = [name for name in source_groups.values() if target.vertex_groups.get(name) is None]
    if missing and not create_groups:
        raise InvalidInputError(
            f"Target lacks groups {missing} and createGroups is false"
        )

    kd = kdtree.KDTree(len(source.data.vertices))
    for vertex in source.data.vertices:
        kd.insert(vertex.co, vertex.index)
    kd.balance()

    # Collect per target group: {group_name: {weight: [indices]}}
    plan: dict[str, dict[float, list[int]]] = {}
    for vertex in target.data.vertices:
        _, nearest_index, _ = kd.find(vertex.co)
        source_vertex = source.data.vertices[nearest_index]
        for entry in source_vertex.groups:
            name = source_groups[entry.group]
            if entry.weight > 0:
                plan.setdefault(name, {}).setdefault(entry.weight, []).append(vertex.index)

    with composite_undo(f"vertex_group_transfer_weights:{source.name}->{target.name}"):
        for name in missing:
            target.vertex_groups.new(name=name)
        for name, by_weight in plan.items():
            group = target.vertex_groups[name]
            for weight, indices in by_weight.items():
                group.add(indices, weight, "REPLACE")
    return {
        "ok": True,
        "data": {
            "sourceName": source.name,
            "targetName": target.name,
            "groupsTransferred": sorted(plan.keys()),
            "groupsCreated": missing,
            "verticesWeighted": len({i for by_w in plan.values() for idxs in by_w.values() for i in idxs}),
        },
        "refs": {"objectName": target.name},
    }


def _evaluated_positions(obj) -> list:
    import bpy  # type: ignore

    depsgraph = bpy.context.evaluated_depsgraph_get()
    evaluated = obj.evaluated_get(depsgraph)
    mesh = evaluated.to_mesh()
    try:
        return [tuple(v.co) for v in mesh.vertices]
    finally:
        evaluated.to_mesh_clear()


@handler("POST", "/armature/validate_deformation")
def armature_validate_deformation(body: dict[str, Any]) -> dict[str, Any]:
    """Measure REAL deformation: pose bones, read the evaluated mesh.

    Body: {objectName (mesh), armatureName?, poses: [{boneName, rotationEuler}],
           excessiveThreshold?: number (default 1.0, in mesh units)}
    Per pose: displacement stats, vertices weighted to the posed bone
    that did NOT move (disconnected influence), vertices moving more
    than the threshold (excessive), NaN vertices. The original pose
    is restored afterwards, whatever happens.
    """
    import bpy  # type: ignore

    obj = _mesh_object(body)
    arm = _armature_for(obj, body.get("armatureName"))
    if arm is None:
        raise InvalidInputError(
            f"{obj.name!r} has no Armature modifier; deformation cannot be validated"
        )
    poses = body.get("poses")
    if not isinstance(poses, list) or not poses:
        raise InvalidInputError("poses must be a non-empty list of {boneName, rotationEuler}")
    threshold = float(body.get("excessiveThreshold", 1.0))
    if not math.isfinite(threshold) or threshold <= 0:
        raise InvalidInputError("excessiveThreshold must be a positive finite number")
    for pose in poses:
        bone_name = pose.get("boneName") if isinstance(pose, dict) else None
        if not bone_name or arm.data.bones.get(bone_name) is None:
            raise InvalidInputError(f"pose references unknown bone {bone_name!r}")
        rotation = pose.get("rotationEuler")
        if not rotation or len(rotation) != 3 or any(
            not isinstance(v, (int, float)) or isinstance(v, bool) or not math.isfinite(v) for v in rotation
        ):
            raise InvalidInputError(f"pose for {bone_name!r} needs rotationEuler [x,y,z] of finite numbers")

    # Weights per bone-group for the static-influence check.
    group_index_by_name = {vg.name: vg.index for vg in obj.vertex_groups}
    weights_by_bone: dict[str, dict[int, float]] = {}
    for pose in poses:
        bone_name = pose["boneName"]
        group_index = group_index_by_name.get(bone_name)
        per_vertex: dict[int, float] = {}
        if group_index is not None:
            for vertex in obj.data.vertices:
                for entry in vertex.groups:
                    if entry.group == group_index and entry.weight > 0:
                        per_vertex[vertex.index] = entry.weight
        weights_by_bone[bone_name] = per_vertex

    saved_pose = {
        pb.name: (list(pb.location), list(pb.rotation_euler), list(pb.scale))
        for pb in arm.pose.bones
    }
    results: list[dict[str, Any]] = []
    try:
        bpy.context.view_layer.update()
        rest_positions = _evaluated_positions(obj)
        for pose in poses:
            bone_name = pose["boneName"]
            pose_bone = arm.pose.bones[bone_name]
            pose_bone.rotation_mode = "XYZ"
            pose_bone.rotation_euler = tuple(float(v) for v in pose["rotationEuler"])
            bpy.context.view_layer.update()
            posed_positions = _evaluated_positions(obj)

            max_disp = 0.0
            total_disp = 0.0
            moved = 0
            excessive = 0
            nan_vertices = 0
            for i, (rest, posed) in enumerate(zip(rest_positions, posed_positions)):
                if any(not math.isfinite(c) for c in posed):
                    nan_vertices += 1
                    continue
                disp = math.dist(rest, posed)
                max_disp = max(max_disp, disp)
                total_disp += disp
                if disp > 1e-5:
                    moved += 1
                if disp > threshold:
                    excessive += 1
            static_weighted = sum(
                1
                for vertex_index, weight in weights_by_bone[bone_name].items()
                if weight >= 0.5
                and math.dist(rest_positions[vertex_index], posed_positions[vertex_index]) <= 1e-5
            )
            count = len(rest_positions)
            results.append({
                "boneName": bone_name,
                "vertexCount": count,
                "movedVertices": moved,
                "maxDisplacement": max_disp,
                "meanDisplacement": (total_disp / count) if count else 0.0,
                "excessiveVertices": excessive,
                "staticWeightedVertices": static_weighted,
                "nanVertices": nan_vertices,
            })
            pose_bone.rotation_euler = (0.0, 0.0, 0.0)
            bpy.context.view_layer.update()
    finally:
        for name, (loc, rot, scale) in saved_pose.items():
            pose_bone = arm.pose.bones[name]
            pose_bone.location = tuple(loc)
            pose_bone.rotation_euler = tuple(rot)
            pose_bone.scale = tuple(scale)
        bpy.context.view_layer.update()

    warnings: list[str] = []
    for result in results:
        if result["staticWeightedVertices"]:
            warnings.append(
                f"Bone {result['boneName']!r}: {result['staticWeightedVertices']} vertices "
                "are weighted >= 0.5 to it but did not move — influence is disconnected."
            )
        if result["excessiveVertices"]:
            warnings.append(
                f"Bone {result['boneName']!r}: {result['excessiveVertices']} vertices moved "
                f"more than the {threshold} threshold."
            )
        if result["nanVertices"]:
            warnings.append(f"Bone {result['boneName']!r}: {result['nanVertices']} NaN vertices.")
    return {
        "ok": True,
        "data": {
            "objectName": obj.name,
            "armatureName": arm.name,
            "poses": results,
            "poseRestored": True,
        },
        "refs": {"objectName": obj.name},
        "warnings": warnings,
    }
