"""Import normalization handler (fork addition).

Importers bring meshes in with whatever axis convention, unit scale and
object transform the source format used — the MakeHuman OBJ, for example,
arrives Y-up, decimeters-tall and with the axis conversion parked in the
*object* rotation (+90 degrees on X), which silently breaks rigging and
camera math downstream.

`POST /import/normalize` canonicalizes a mesh in place:

1. bake the object's world transform into the mesh data and reset the
   object transform to identity;
2. if the long axis is not Z, rotate the vertices so it is — the "up" end
   is detected from the cross-section profile (the head end of a humanoid
   is far narrower than the feet end), never assumed;
3. scale uniformly so the height equals ``targetHeight`` meters;
4. center on X/Y and rest the lowest vertex on z=0 (optional);
5. optionally switch polygons to smooth shading.

All vertex math runs through numpy ``foreach_get``/``foreach_set`` — no
matrix-convention surprises, no operators, no mode switches.
"""

from __future__ import annotations

from typing import Any

from ..helpers import InvalidInputError, composite_undo, get_object
from ..server import handler


def _profile_extents(vs, axis: int, n: int = 20):
    import numpy as np  # type: ignore

    lo, hi = float(vs[:, axis].min()), float(vs[:, axis].max())
    other = [j for j in range(3) if j != axis][0]
    ext = []
    for i in range(n):
        a = lo + (hi - lo) * i / n
        b = lo + (hi - lo) * (i + 1) / n
        sel = vs[(vs[:, axis] >= a) & (vs[:, axis] < b)]
        ext.append(float(sel[:, other].max() - sel[:, other].min()) if len(sel) else 0.0)
    return ext


@handler("POST", "/import/normalize")
def import_normalize(body: dict[str, Any]) -> dict[str, Any]:
    import numpy as np  # type: ignore

    name = body.get("objectName")
    if not name:
        raise InvalidInputError("objectName is required")
    obj = get_object(name)
    if obj.type != "MESH":
        raise InvalidInputError(f"object {name!r} is not a mesh")
    target_height = float(body.get("targetHeight", 1.75))
    if target_height <= 0:
        raise InvalidInputError("targetHeight must be positive")
    ground = bool(body.get("groundOrigin", True))
    smooth = bool(body.get("smoothNormals", True))

    me = obj.data
    with composite_undo(f"import_normalize:{name}"):
        # 1) bake world transform, reset object transform
        me.transform(obj.matrix_world)
        obj.matrix_world = (
            (1, 0, 0, 0),
            (0, 1, 0, 0),
            (0, 0, 1, 0),
            (0, 0, 0, 1),
        )

        def read_vs():
            arr = np.empty(len(me.vertices) * 3, dtype=np.float64)
            me.vertices.foreach_get("co", arr)
            return arr.reshape(-1, 3)

        def write_vs(arr) -> None:
            me.vertices.foreach_set("co", arr.reshape(-1).astype(np.float32))
            me.update()

        vs = read_vs()
        dims_before = vs.max(axis=0) - vs.min(axis=0)

        # 2) rotate the long axis onto Z (head end detected, not assumed)
        rotated = False
        long_axis = int(np.argmax(dims_before))
        if long_axis != 2:
            ext = _profile_extents(vs, long_axis)
            head_positive = float(np.mean(ext[-3:])) < float(np.mean(ext[:3]))
            x, y, z = vs[:, 0].copy(), vs[:, 1].copy(), vs[:, 2].copy()
            if long_axis == 1:
                vs = np.stack([x, -z, y], axis=1) if head_positive else np.stack([x, z, -y], axis=1)
            else:
                vs = np.stack([z, y, x], axis=1) if head_positive else np.stack([-z, y, -x], axis=1)
            rotated = True

        # 3) uniform scale to target height
        height = float(vs[:, 2].max() - vs[:, 2].min())
        if height <= 0:
            raise InvalidInputError("mesh has zero height after rotation")
        scale = target_height / height
        vs = vs * scale

        # 4) center X/Y, ground on Z
        bb_min, bb_max = vs.min(axis=0), vs.max(axis=0)
        offset = np.array([
            (bb_min[0] + bb_max[0]) / 2,
            (bb_min[1] + bb_max[1]) / 2,
            bb_min[2] if ground else 0.0,
        ])
        vs = vs - offset
        write_vs(vs)

        # 5) smooth shading (raw imports usually arrive faceted)
        if smooth:
            for p in me.polygons:
                p.use_smooth = True
            try:
                import bpy  # type: ignore

                bpy.context.view_layer.objects.active = obj
                bpy.ops.mesh.customdata_custom_splitnormals_clear()
            except Exception:  # noqa: BLE001
                pass
            me.update()

        dims_after = vs.max(axis=0) - vs.min(axis=0)

    return {
        "ok": True,
        "data": {
            "objectName": name,
            "dimensionsBefore": [round(float(d), 4) for d in dims_before],
            "dimensionsAfter": [round(float(d), 4) for d in dims_after],
            "rotatedToZUp": rotated,
            "scaleApplied": round(scale, 6),
            "targetHeight": target_height,
        },
        "refs": {"objectName": name},
    }
