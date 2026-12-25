"""Render handlers (B9)."""

from __future__ import annotations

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
            "background mode without EGL, where EEVEE aborts the process. "
            "Set the scene engine to CYCLES (render_set_engine) or use "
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


@handler("POST", "/render/set_view_transform")
def render_set_view_transform(body: dict[str, Any]) -> dict[str, Any]:
    """Set the scene color-management view transform (S6-08).

    Body: {sceneName?, viewTransform?: 'Standard'|'AgX'|'Filmic'|...,
           look?: str, exposure?: float, gamma?: float}
    Default Blender uses AgX which desaturates — set 'Standard' for vivid,
    reference-true color.
    """
    scene = get_scene(body.get("sceneName"))
    vs = scene.view_settings
    vt = body.get("viewTransform")
    look = body.get("look")
    exposure = body.get("exposure")
    gamma = body.get("gamma")
    with composite_undo(f"render_set_view_transform:{scene.name}"):
        if vt is not None:
            try:
                vs.view_transform = str(vt)
            except (TypeError, ValueError) as exc:
                raise InvalidInputError(f"Unknown viewTransform {vt!r}: {exc}") from exc
        if look is not None:
            try:
                vs.look = str(look)
            except (TypeError, ValueError):
                pass
        if exposure is not None:
            vs.exposure = float(exposure)
        if gamma is not None:
            vs.gamma = float(gamma)
    return {
        "ok": True,
        "data": {
            "sceneName": scene.name,
            "viewTransform": vs.view_transform,
            "look": vs.look,
            "exposure": vs.exposure,
            "gamma": vs.gamma,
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
