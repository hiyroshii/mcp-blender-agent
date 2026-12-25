"""Environment capability handler — what this Blender process can safely do.

Agents consult this before choosing a render path: on a headless host
without EGL, EEVEE renders and viewport screenshots abort the whole
Blender process, so the safe path (Cycles) has to be picked up front.
"""

from __future__ import annotations

from typing import Any

from ..environment import capabilities
from ..server import handler


@handler("GET", "/server/environment")
def server_environment(body: dict[str, Any]) -> dict[str, Any]:
    caps = capabilities()
    return {"ok": True, "data": caps, "refs": {}}
