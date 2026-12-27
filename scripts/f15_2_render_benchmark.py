import json
import sys
import time

import bpy


def build_scene():
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.object.delete(use_global=False)
    scene = bpy.context.scene
    scene.render.image_settings.file_format = "PNG"
    scene.render.resolution_percentage = 100
    scene.render.film_transparent = False
    scene.view_settings.view_transform = "AgX"

    materials = []
    for name, color, metallic, roughness in (
        ("Ceramic", (0.08, 0.24, 0.58, 1), 0.15, 0.26),
        ("Copper", (0.56, 0.16, 0.045, 1), 0.72, 0.31),
        ("Ivory", (0.72, 0.62, 0.40, 1), 0.0, 0.48),
    ):
        material = bpy.data.materials.new(name)
        material.diffuse_color = color
        material.use_nodes = True
        shader = material.node_tree.nodes.get("Principled BSDF")
        shader.inputs["Base Color"].default_value = color
        shader.inputs["Metallic"].default_value = metallic
        shader.inputs["Roughness"].default_value = roughness
        materials.append(material)

    bpy.ops.mesh.primitive_plane_add(size=12, location=(0, 0, -0.7))
    bpy.context.object.name = "Ground"
    bpy.context.object.data.materials.append(materials[2])
    for index in range(10):
        x = (index % 5 - 2) * 1.55
        y = (index // 5 - 0.5) * 1.8
        bpy.ops.mesh.primitive_uv_sphere_add(segments=48, ring_count=32, radius=0.62, location=(x, y, 0))
        obj = bpy.context.object
        obj.name = f"Sphere_{index:02d}"
        obj.data.materials.append(materials[index % len(materials)])
        modifier = obj.modifiers.new("Surface", "SUBSURF")
        modifier.levels = 1
        obj.modifiers.new("Edge", "BEVEL").width = 0.04

    bpy.ops.object.camera_add(location=(7.2, -11.4, 7.1))
    camera = bpy.context.object
    camera.name = "BenchmarkCamera"
    camera.rotation_euler = (1.02, 0, 0.56)
    camera.data.lens = 52
    scene.camera = camera
    for name, location, power, size, color in (
        ("Key", (2, -4, 7), 1250, 5.0, (1.0, 0.79, 0.62)),
        ("Fill", (-5, -1, 3), 800, 4.0, (0.55, 0.7, 1.0)),
        ("Rim", (1, 5, 5), 1500, 3.5, (1.0, 0.48, 0.25)),
    ):
        bpy.ops.object.light_add(type="AREA", location=location)
        light = bpy.context.object
        light.name = name
        light.data.energy = power
        light.data.shape = "DISK"
        light.data.size = size
        light.data.color = color
        light.rotation_euler = (0.45, 0, 0.35)
    scene.world.color = (0.08, 0.08, 0.08)
    return scene


def hip_available():
    try:
        prefs = bpy.context.preferences.addons["cycles"].preferences
        prefs.compute_device_type = "HIP"
        prefs.get_devices()
        devices = [{"name": d.name, "type": d.type} for d in prefs.devices if d.type == "HIP"]
        return devices
    except Exception as exc:
        return {"error": str(exc)}


def main():
    args = sys.argv[sys.argv.index("--") + 1 :]
    options = dict(zip(args[::2], args[1::2]))
    engine = options["--engine"]
    width, height = map(int, options["--resolution"].split("x"))
    scene = build_scene()
    scene.render.resolution_x = width
    scene.render.resolution_y = height
    scene.render.filepath = options["--output"]
    scene.render.image_settings.file_format = "PNG"
    scene.render.resolution_percentage = 100
    if engine == "EEVEE":
        scene.render.engine = "BLENDER_EEVEE"
        scene.eevee.taa_render_samples = 32
    elif engine in ("CYCLES_CPU", "CYCLES_HIP"):
        scene.render.engine = "CYCLES"
        scene.cycles.samples = 16
        scene.cycles.use_denoising = True
        if engine == "CYCLES_CPU":
            scene.cycles.device = "CPU"
        else:
            devices = hip_available()
            if isinstance(devices, dict) or not devices:
                print(json.dumps({"status": "unavailable", "engine": engine, "devices": devices}))
                return 3
            for device in bpy.context.preferences.addons["cycles"].preferences.devices:
                device.use = device.type == "HIP"
            scene.cycles.device = "GPU"

    timings = []
    for iteration in range(3):
        start = time.perf_counter()
        bpy.ops.render.render(write_still=True)
        timings.append(round(time.perf_counter() - start, 4))
    result = {
        "status": "ok",
        "version": bpy.app.version_string,
        "background": bool(bpy.app.background),
        "platform": sys.platform,
        "engine": engine,
        "resolution": [width, height],
        "seconds": {"first": timings[0], "subsequent": timings[1:]},
        "hipDevices": hip_available() if engine == "CYCLES_HIP" else None,
        "quality": {"rendered": True, "samples": scene.cycles.samples if engine.startswith("CYCLES") else scene.eevee.taa_render_samples},
    }
    print(json.dumps(result))
    if "--quit-after" in options:
        # GUI comparison runs must close their disposable Blender process
        # after recording results; do not leave an extra window behind.
        bpy.app.timers.register(lambda: bpy.ops.wm.quit_blender() and None, first_interval=0.5)
    return 0


if __name__ == "__main__":
    sys.exit(main())
