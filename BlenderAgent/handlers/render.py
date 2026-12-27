"""Render handlers (B9)."""

from __future__ import annotations

import math

import os
from typing import Any

from ..environment import eevee_safe, is_eevee_engine
from ..helpers import (
    BlenderAgentError,
    InvalidInputError,
    composite_undo,
    get_scene,
)
from ..server import handler


def _assert_engine_safe(scene) -> None:
    """Refuse EEVEE renders that would abort this process.

    On a headless host without EGL, an EEVEE render does not fail politely —
    the graphics stack aborts and the whole Blender session dies with it.
    Cycles is never forced on the caller; the structured error tells the
    agent to pick a safe engine explicitly.
    """
    engine = scene.render.engine
    if is_eevee_engine(engine) and not eevee_safe():
        raise BlenderAgentError(
            f"Refusing to render with {engine}: this Blender is running in "
            "background mode without a display, where EEVEE has no safe "
            "GL context path and can abort the process. Run Blender "
            "under a display (a GUI session, or Xvfb on a server), set "
            "the scene engine to CYCLES (render_set_engine), or use "
            "vision_render_preview, which renders with Cycles.",
            error_code="EEVEE_UNSAFE_ENVIRONMENT",
        )


@handler("POST", "/render/set_engine")
def render_set_engine(body: dict[str, Any]) -> dict[str, Any]:
    scene = get_scene(body.get("sceneName"))
    requested = body.get("engine", "CYCLES")
    # Blender 4.2 has BLENDER_EEVEE_NEXT; Blender 5.x renamed it back to BLENDER_EEVEE
    # and removed BLENDER_EEVEE_NEXT. Provide bidirectional fallback so the same
    # tool call works on both versions.
    aliases = {
        "BLENDER_EEVEE_NEXT": "BLENDER_EEVEE",
        "BLENDER_EEVEE": "BLENDER_EEVEE_NEXT",
    }
    attempts = [requested]
    if requested in aliases:
        attempts.append(aliases[requested])

    last_exc: Exception | None = None
    with composite_undo(f"render_set_engine:{scene.name}/{requested}"):
        for candidate in attempts:
            try:
                scene.render.engine = candidate
                last_exc = None
                break
            except (TypeError, ValueError) as exc:
                last_exc = exc
    if last_exc is not None:
        raise InvalidInputError(
            f"Unknown render engine {requested!r} (aliases tried: {attempts}); {last_exc}"
        )
    return {"ok": True, "data": {"sceneName": scene.name, "engine": scene.render.engine},
            "refs": {"sceneName": scene.name}}


@handler("POST", "/render/set_cycles_samples")
def render_set_cycles_samples(body: dict[str, Any]) -> dict[str, Any]:
    """Configure Cycles sampling for the scene.

    Body: {sceneName?, samples: int, useDenoising?: bool,
           useAdaptiveSampling?: bool, adaptiveThreshold?: float}

    Cycles defaults to 4096 samples, which makes quick previews needlessly
    slow on CPU-only hosts; 16-64 samples is the useful preview range.
    """
    scene = get_scene(body.get("sceneName"))
    cycles = getattr(scene, "cycles", None)
    if cycles is None:
        raise InvalidInputError("scene has no Cycles settings")
    samples = body.get("samples")
    if samples is None:
        raise InvalidInputError("samples is required")
    with composite_undo(f"render_set_cycles_samples:{scene.name}/{samples}"):
        cycles.samples = max(1, int(samples))
        if body.get("useDenoising") is not None:
            cycles.use_denoising = bool(body["useDenoising"])
        if body.get("useAdaptiveSampling") is not None:
            cycles.use_adaptive_sampling = bool(body["useAdaptiveSampling"])
        if body.get("adaptiveThreshold") is not None:
            cycles.adaptive_threshold = float(body["adaptiveThreshold"])
    return {
        "ok": True,
        "data": {
            "sceneName": scene.name,
            "samples": cycles.samples,
            "useDenoising": cycles.use_denoising,
            "useAdaptiveSampling": cycles.use_adaptive_sampling,
        },
        "refs": {"sceneName": scene.name},
    }


def _apply_cycles_samples(scene, body: dict[str, Any]) -> None:
    """Optional per-render Cycles sample override (body.cyclesSamples)."""
    samples = body.get("cyclesSamples")
    if samples is None:
        return
    cycles = getattr(scene, "cycles", None)
    if cycles is not None:
        cycles.samples = max(1, int(samples))


@handler("POST", "/render/set_resolution")
def render_set_resolution(body: dict[str, Any]) -> dict[str, Any]:
    scene = get_scene(body.get("sceneName"))
    w = int(body.get("width", 1920))
    h = int(body.get("height", 1080))
    pct = int(body.get("percentage", 100))
    with composite_undo(f"render_set_resolution:{scene.name}/{w}x{h}"):
        scene.render.resolution_x = w
        scene.render.resolution_y = h
        scene.render.resolution_percentage = pct
    return {
        "ok": True,
        "data": {
            "sceneName": scene.name, "width": w, "height": h, "percentage": pct,
        },
        "refs": {"sceneName": scene.name},
    }


@handler("POST", "/render/render_still", timeout=300.0)
def render_render_still(body: dict[str, Any]) -> dict[str, Any]:
    """Render a single frame and save to filepath."""
    import bpy  # type: ignore
    scene = get_scene(body.get("sceneName"))
    filepath = body.get("filepath")
    if not filepath:
        raise InvalidInputError("filepath is required")
    _assert_engine_safe(scene)
    _apply_cycles_samples(scene, body)
    d = os.path.dirname(filepath)
    if d and not os.path.isdir(d):
        os.makedirs(d, exist_ok=True)
    scene.render.filepath = filepath
    scene.render.image_settings.file_format = body.get("fileFormat", "PNG")
    bpy.ops.render.render(write_still=True)
    return {
        "ok": True,
        "data": {"sceneName": scene.name, "filepath": scene.render.filepath},
        "refs": {"sceneName": scene.name, "filepath": scene.render.filepath},
    }


@handler("POST", "/render/render_animation", timeout=900.0)
def render_render_animation(body: dict[str, Any]) -> dict[str, Any]:
    import bpy  # type: ignore
    scene = get_scene(body.get("sceneName"))
    filepath = body.get("filepathPrefix")
    if not filepath:
        raise InvalidInputError("filepathPrefix is required")
    _assert_engine_safe(scene)
    _apply_cycles_samples(scene, body)
    d = os.path.dirname(filepath)
    if d and not os.path.isdir(d):
        os.makedirs(d, exist_ok=True)
    scene.render.filepath = filepath
    scene.render.image_settings.file_format = body.get("fileFormat", "PNG")
    bpy.ops.render.render(animation=True)
    return {
        "ok": True,
        "data": {
            "sceneName": scene.name,
            "filepathPrefix": scene.render.filepath,
            "frameStart": scene.frame_start,
            "frameEnd": scene.frame_end,
        },
        "refs": {"sceneName": scene.name},
    }


# Color-management enums are DYNAMIC in Blender: the static RNA
# enum_items for view_transform/look carry only a 'NONE'
# placeholder, and the real values come from the OCIO config at
# runtime (look validity even depends on the active view
# transform — probed on 4.2.9 and 5.3.1: AgX offers 'AgX - Punchy',
# Filmic/Standard offer the contrast ladder). Discovery therefore
# trial-assigns a candidate union on a THROWAWAY scene and keeps
# what the running Blender accepts; the user's scene is never
# touched by discovery. A failed RNA enum assignment is atomic
# (the property keeps its previous value), which is what makes
# trial assignment a safe probe.
_VIEW_TRANSFORM_CANDIDATES = [
    "Standard", "AgX", "Filmic", "Filmic Log", "Raw",
    "Khronos PBR Neutral", "False Color", "ACES", "None", "XYZ", "sRGB",
]
_LOOK_CANDIDATES = [
    "None", "AgX - Punchy", "AgX - Golden", "Punchy", "Golden",
    "Very Low Contrast", "Low Contrast", "Medium Low Contrast",
    "Medium Contrast", "Medium High Contrast", "High Contrast",
    "Very High Contrast",
]
_PROBE_SCENE_NAME = "__BlenderAgentCMProbe"


def _probe_view_settings():
    """A throwaway scene's view settings, for enum discovery."""
    import bpy  # type: ignore

    leftover = bpy.data.scenes.get(_PROBE_SCENE_NAME)
    if leftover is not None:
        bpy.data.scenes.remove(leftover)
    return bpy.data.scenes.new(_PROBE_SCENE_NAME)


def _drop_probe_scene() -> None:
    import bpy  # type: ignore

    probe = bpy.data.scenes.get(_PROBE_SCENE_NAME)
    if probe is not None:
        bpy.data.scenes.remove(probe)


def _available_view_transforms() -> list[str]:
    probe = _probe_view_settings()
    try:
        available = []
        for candidate in _VIEW_TRANSFORM_CANDIDATES:
            try:
                probe.view_settings.view_transform = candidate
                available.append(candidate)
            except (TypeError, ValueError):
                continue
        return available
    finally:
        _drop_probe_scene()


def _available_looks(view_transform: str) -> list[str]:
    """Looks the running Blender accepts UNDER a given transform."""
    probe = _probe_view_settings()
    try:
        try:
            probe.view_settings.view_transform = view_transform
        except (TypeError, ValueError):
            return []
        available = []
        for candidate in _LOOK_CANDIDATES:
            try:
                probe.view_settings.look = candidate
                available.append(candidate)
            except (TypeError, ValueError):
                continue
        return available
    finally:
        _drop_probe_scene()


def _color_management_state(scene) -> dict[str, Any]:
    vs = scene.view_settings
    return {
        "sceneName": scene.name,
        "displayDevice": scene.display_settings.display_device,
        "viewTransform": vs.view_transform,
        "look": vs.look,
        "exposure": vs.exposure,
        "gamma": vs.gamma,
        "availableViewTransforms": _available_view_transforms(),
        "availableLooks": _available_looks(vs.view_transform),
        "filmTransparent": scene.render.film_transparent,
        "engine": scene.render.engine,
    }


@handler("POST", "/render/get_color_management")
def render_get_color_management(body: dict[str, Any]) -> dict[str, Any]:
    """Read the scene's color management (Phase 11). Read-only.

    Body: {sceneName?}
    Reports the current display device, view transform, look,
    exposure and gamma, the film (transparent background) state and
    engine — plus the view transforms and looks THIS Blender
    actually offers, discovered from the live RNA enums.
    """
    scene = get_scene(body.get("sceneName"))
    return {
        "ok": True,
        "data": _color_management_state(scene),
        "refs": {"sceneName": scene.name},
    }


@handler("POST", "/render/set_view_transform")
def render_set_view_transform(body: dict[str, Any]) -> dict[str, Any]:
    """Set the scene color-management view transform (S6-08).

    Body: {sceneName?, viewTransform?: 'Standard'|'AgX'|'Filmic'|...,
           look?: str, exposure?: float, gamma?: float,
           filmTransparent?: bool}
    Default Blender uses AgX which desaturates — set 'Standard' for vivid,
    reference-true color.

    Phase 11: every value is validated against the live enums and
    finite-number checks BEFORE anything is applied — an unknown
    view transform or look is a structured error listing the valid
    options, never a silent no-op (the look used to be swallowed).
    """
    scene = get_scene(body.get("sceneName"))
    vs = scene.view_settings
    vt = body.get("viewTransform")
    look = body.get("look")
    exposure = body.get("exposure")
    gamma = body.get("gamma")
    film = body.get("filmTransparent")
    if vt is not None:
        available = _available_view_transforms()
        if str(vt) not in available:
            raise InvalidInputError(
                f"Unknown viewTransform {vt!r}. Available: {available}"
            )
    if look is not None:
        # Look validity depends on the transform in effect AFTER
        # this call: the requested one when it is also being set.
        effective_transform = str(vt) if vt is not None else vs.view_transform
        available_looks = _available_looks(effective_transform)
        if str(look) not in available_looks:
            raise InvalidInputError(
                f"Unknown look {look!r} for view transform "
                f"{effective_transform!r}. Available: {available_looks}"
            )
    for label, value in (("exposure", exposure), ("gamma", gamma)):
        if value is not None and (
            isinstance(value, bool)
            or not isinstance(value, (int, float))
            or not math.isfinite(value)
        ):
            raise InvalidInputError(f"{label} must be a finite number (got {value!r})")
    if film is not None and not isinstance(film, bool):
        raise InvalidInputError(f"filmTransparent must be a boolean (got {film!r})")
    with composite_undo(f"render_set_view_transform:{scene.name}"):
        if vt is not None:
            vs.view_transform = str(vt)
        if look is not None:
            vs.look = str(look)
        if exposure is not None:
            vs.exposure = float(exposure)
        if gamma is not None:
            vs.gamma = float(gamma)
        if film is not None:
            scene.render.film_transparent = film
    state = _color_management_state(scene)
    return {
        "ok": True,
        "data": {
            "sceneName": state["sceneName"],
            "viewTransform": state["viewTransform"],
            "look": state["look"],
            "exposure": state["exposure"],
            "gamma": state["gamma"],
            "filmTransparent": state["filmTransparent"],
        },
        "refs": {"sceneName": scene.name},
    }


@handler("POST", "/render/set_output")
def render_set_output(body: dict[str, Any]) -> dict[str, Any]:
    """Configure render output filepath, file format, color depth, frames, fps.

    Body: {sceneName?: str, filepath?: str, fileFormat?: str, colorMode?: 'BW'|'RGB'|'RGBA',
           colorDepth?: '8'|'16'|'32', frameStart?: int, frameEnd?: int, frameStep?: int,
           fps?: int, fpsBase?: float, compression?: int (0-100 for PNG)}

    file_format values supported by Blender: PNG, JPEG, BMP, IRIS, OPEN_EXR,
    OPEN_EXR_MULTILAYER, HDR, TIFF, TARGA, TARGA_RAW, CINEON, DPX, WEBP, AVI_JPEG,
    AVI_RAW, FFMPEG.
    """
    scene = get_scene(body.get("sceneName"))
    rs = scene.render
    isettings = rs.image_settings

    filepath = body.get("filepath")
    file_format = body.get("fileFormat")
    color_mode = body.get("colorMode")
    color_depth = body.get("colorDepth")
    frame_start = body.get("frameStart")
    frame_end = body.get("frameEnd")
    frame_step = body.get("frameStep")
    fps = body.get("fps")
    fps_base = body.get("fpsBase")
    compression = body.get("compression")

    with composite_undo(f"render_set_output:{scene.name}"):
        if filepath is not None:
            rs.filepath = str(filepath)
        if file_format is not None:
            try:
                isettings.file_format = str(file_format)
            except (TypeError, ValueError) as exc:
                raise InvalidInputError(
                    f"Unknown fileFormat {file_format!r}: {exc}"
                ) from exc
        if color_mode is not None:
            try:
                isettings.color_mode = str(color_mode)
            except (TypeError, ValueError) as exc:
                raise InvalidInputError(
                    f"Unknown colorMode {color_mode!r}: {exc}"
                ) from exc
        if color_depth is not None:
            try:
                isettings.color_depth = str(color_depth)
            except (TypeError, ValueError) as exc:
                raise InvalidInputError(
                    f"Unknown colorDepth {color_depth!r}: {exc}"
                ) from exc
        if compression is not None:
            try:
                isettings.compression = int(compression)
            except (TypeError, ValueError, AttributeError):
                pass
        if frame_start is not None:
            scene.frame_start = int(frame_start)
        if frame_end is not None:
            scene.frame_end = int(frame_end)
        if frame_step is not None:
            scene.frame_step = int(frame_step)
        if fps is not None:
            rs.fps = int(fps)
        if fps_base is not None:
            rs.fps_base = float(fps_base)

    return {
        "ok": True,
        "data": {
            "sceneName": scene.name,
            "filepath": rs.filepath,
            "fileFormat": isettings.file_format,
            "colorMode": isettings.color_mode,
            "colorDepth": isettings.color_depth,
            "frameStart": scene.frame_start,
            "frameEnd": scene.frame_end,
            "frameStep": scene.frame_step,
            "fps": rs.fps,
            "fpsBase": rs.fps_base,
        },
        "refs": {"sceneName": scene.name},
    }
