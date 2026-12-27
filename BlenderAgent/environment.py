"""Runtime environment capability detection.

BlenderAgent must run in two very different worlds:

* an interactive GUI workstation (window, GPU, real OpenGL context), and
* a headless server / VM / container (``blender --background``, often with
  no GPU and no EGL library at all).

In the second world, touching the EEVEE engine or a viewport operator does
not raise a Python error — the process aborts inside the graphics stack
(observed: ``Couldn't open libEGL.so.1`` followed by SIGABRT, killing the
whole Blender session). Handlers therefore consult this module *before*
choosing a render path, so an unsafe operation can be refused with a
structured error instead of crashing the host process.

Probes are cheap and cached: library lookup goes through the loader cache
(``ctypes.util.find_library``) and well-known paths — nothing is dlopen'ed
and no GL context is ever created here.

Phase 14.1 refinement: EGL *presence* turned out not to imply a working
EEVEE context. With libEGL installed on an EGL-less VM, Blender 4.2.9
rendered EEVEE headless, but Blender 5.3.1's EGL context creation failed
with EGL_BAD_MATCH on Mesa's surfaceless platform. The route verified on
BOTH supported versions is a live display (the GLX path under Xvfb), so
``eeveeSafe`` in background mode keys on ``DISPLAY``; ``eglAvailable``
stays reported for information only.
"""

from __future__ import annotations

import ctypes.util
import os
import platform
from typing import Any, Optional

_EEVEE_ENGINES = ("BLENDER_EEVEE", "BLENDER_EEVEE_NEXT")

_cache: Optional[dict[str, Any]] = None


def _egl_available() -> bool:
    """True when an EGL runtime library is present on this system."""
    try:
        if ctypes.util.find_library("EGL"):
            return True
    except Exception:  # noqa: BLE001 — probe must never raise
        pass
    candidates = (
        "/usr/lib/x86_64-linux-gnu/libEGL.so.1",
        "/usr/lib/aarch64-linux-gnu/libEGL.so.1",
        "/usr/lib/libEGL.so.1",
        "/usr/lib64/libEGL.so.1",
    )
    return any(os.path.exists(p) for p in candidates)


def _cycles_devices() -> list[dict[str, Any]]:
    """Best-effort list of Cycles compute devices (never raises)."""
    try:
        import bpy  # type: ignore

        prefs = bpy.context.preferences.addons["cycles"].preferences
        try:
            prefs.get_devices()
        except Exception:  # noqa: BLE001
            pass
        return [
            {"name": d.name, "type": d.type, "use": bool(d.use)}
            for d in prefs.devices
        ]
    except Exception:  # noqa: BLE001
        return []


def capabilities() -> dict[str, Any]:
    """Snapshot of what this Blender process can safely do.

    Keys:
        background:      running under ``blender --background`` (no window).
        eglAvailable:    an EGL runtime library was found (informational;
                         presence alone does not guarantee a working
                         EEVEE context — see module docstring).
        displayAvailable: a live X display is present (``DISPLAY`` set).
        eeveeSafe:       EEVEE may be used — a GUI session always has a GL
                         context; a background session needs a live
                         display (the verified GLX route, e.g. Xvfb).
        viewportSafe:    interactive viewport operators may be used.
        cyclesDevices:   Cycles compute devices reported by Blender.
        gpuComputeAvailable: a non-CPU Cycles device exists.
    """
    global _cache
    if _cache is not None:
        return _cache
    import bpy  # type: ignore

    background = bool(bpy.app.background)
    egl = _egl_available()
    display = bool(os.environ.get("DISPLAY"))
    devices = _cycles_devices()
    _cache = {
        "blenderVersion": bpy.app.version_string,
        "background": background,
        "platform": platform.system().lower(),
        "eglAvailable": egl,
        "displayAvailable": display,
        "eeveeSafe": (not background) or display,
        "viewportSafe": not background,
        "cyclesDevices": devices,
        "gpuComputeAvailable": any(d["type"] != "CPU" for d in devices),
    }
    return _cache


def eevee_safe() -> bool:
    return bool(capabilities()["eeveeSafe"])


def viewport_safe() -> bool:
    return bool(capabilities()["viewportSafe"])


def is_eevee_engine(engine: Optional[str]) -> bool:
    return engine in _EEVEE_ENGINES
