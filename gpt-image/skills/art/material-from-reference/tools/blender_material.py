"""在 Blender 里用一套贴图搭材质并渲染预览图（后台运行，不开界面）。

贴图按后缀找：<名>_BC（基础色）、<名>_H（高度）、<名>_N（法线，DirectX 约定）、<名>_ORM（R=AO G=粗糙度 B=金属度）。
只有 _BC 是必需的；缺哪张就不接哪张。

用法（-- 后面是本脚本的参数）：
  blender -b --python blender_material.py -- --textures <贴图目录> --name <名> --out <预览图.png>
      [--shape cylinder|wall]   预览形状，默认 cylinder（参考图是材质球 / 圆柱时用）
      [--tile 1.0]              一张贴图覆盖多少米
      [--depth 0.025]           高度图从最低到最高的真实深度（米）
      [--midlevel 0.5]          高度图里哪个灰度算原表面
      [--relief displace|normal] 凹凸怎么做：displace = 真位移（默认，轮廓也有凹凸）；normal = 只用法线贴图（快）
      [--sun-yaw -35 --sun-pitch 40 --sun-strength 4.0]  太阳：水平角（0 = 从相机这边照，正偏右、负偏左）、仰角（度）、强度
      [--ao 0.85]               AO 乘到基础色上的强度
      [--saturation 1.0 --brightness 1.0 --roughness 1.0]  整体饱和度、亮度、粗糙度的倍数（快速试值用）
      [--size 900x1000] [--samples 48]
      [--save <文件.blend>]     另存工程，方便在 Blender 里打开继续调

材质节点：
  贴图坐标 = 模型 UV（脚本生成的网格按真实尺寸铺好了 UV，圆柱一圈正好是整数张）
  基础色 × lerp(1, AO, AO 强度) → Principled BSDF 的 Base Color
  粗糙度、金属度 → Roughness、Metallic
  displace：高度 → Displacement 节点 → 材质输出的 Displacement（位移 + 凹凸）；这时不接法线贴图，免得同一个起伏算两遍
  normal：法线贴图先把绿通道反过来（DirectX → Blender 的 OpenGL 约定）再接 Normal Map 节点
"""
import math
import sys
from pathlib import Path

import bmesh
import bpy


def parse():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    a = {"shape": "cylinder", "tile": 1.0, "depth": 0.025, "midlevel": 0.5, "relief": "displace", "sun_yaw": -35.0,
         "sun_pitch": 40.0, "sun_strength": 4.0, "size": "900x1000", "samples": 48, "ao": 0.85, "saturation": 1.0, "brightness": 1.0, "roughness": 1.0, "save": None}
    i = 0
    while i < len(argv):
        k = argv[i].lstrip("-").replace("-", "_")
        a[k] = argv[i + 1]
        i += 2
    for k in ("tile", "depth", "midlevel", "sun_yaw", "sun_pitch", "sun_strength", "ao", "saturation", "brightness", "roughness"):
        a[k] = float(a[k])
    a["samples"] = int(a["samples"])
    for k in ("textures", "name", "out"):
        if k not in a:
            raise SystemExit(f"缺参数 --{k}\n{__doc__}")
    a["textures"] = str(Path(a["textures"]).resolve())  # 先转成绝对路径：Blender 里相对路径是相对工程文件的
    a["out"] = str(Path(a["out"]).resolve())
    if a["save"]:
        a["save"] = str(Path(a["save"]).resolve())
    return a


def find_map(folder, name, suffix):
    for ext in (".png", ".jpg", ".jpeg", ".tga", ".exr"):
        p = Path(folder) / f"{name}_{suffix}{ext}"
        if p.exists():
            return p
    return None


def image_node(nt, path, non_color, uv, x, y):
    n = nt.nodes.new("ShaderNodeTexImage")
    n.image = bpy.data.images.load(str(path))
    if non_color:
        n.image.colorspace_settings.name = "Non-Color"
    n.location = (x, y)
    nt.links.new(uv, n.inputs["Vector"])
    return n


def build_material(a):
    mat = bpy.data.materials.new("M_" + a["name"])
    if mat.node_tree is None:  # 旧版本要先打开节点；新版本材质自带节点树
        mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    out.location = (600, 0)
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.location = (250, 0)
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])
    uv = nt.nodes.new("ShaderNodeTexCoord")
    uv.location = (-1100, 0)
    uv = uv.outputs["UV"]

    used = []
    bc = find_map(a["textures"], a["name"], "BC")
    if not bc:
        raise SystemExit(f"找不到 {a['name']}_BC")
    used.append("BC")
    color = image_node(nt, bc, False, uv, -800, 300).outputs["Color"]

    orm = find_map(a["textures"], a["name"], "ORM")
    if orm:
        used.append("ORM")
        sep = nt.nodes.new("ShaderNodeSeparateColor")
        sep.location = (-500, 0)
        nt.links.new(image_node(nt, orm, True, uv, -800, 0).outputs["Color"], sep.inputs[0])
        # AO：Principled BSDF 没有 AO 输入，乘到基础色上。lerp(1, AO, 强度)
        ao = nt.nodes.new("ShaderNodeMapRange")
        ao.location = (-300, 150)
        ao.inputs["To Min"].default_value = 1.0 - a["ao"]
        nt.links.new(sep.outputs[0], ao.inputs["Value"])
        mul = nt.nodes.new("ShaderNodeMix")
        mul.data_type = "RGBA"
        mul.blend_type = "MULTIPLY"
        mul.location = (-50, 300)
        mul.inputs[0].default_value = 1.0
        nt.links.new(color, mul.inputs[6])
        nt.links.new(ao.outputs["Result"], mul.inputs[7])
        color = mul.outputs[2]
        if a["roughness"] != 1.0:
            rs = nt.nodes.new("ShaderNodeMath")
            rs.operation = "MULTIPLY"
            rs.use_clamp = True
            rs.inputs[1].default_value = a["roughness"]
            rs.location = (-50, -50)
            nt.links.new(sep.outputs[1], rs.inputs[0])
            nt.links.new(rs.outputs[0], bsdf.inputs["Roughness"])
        else:
            nt.links.new(sep.outputs[1], bsdf.inputs["Roughness"])
        nt.links.new(sep.outputs[2], bsdf.inputs["Metallic"])
    else:
        bsdf.inputs["Roughness"].default_value = 0.85
    if a["saturation"] != 1.0 or a["brightness"] != 1.0:  # 整体调色：快速试饱和度和亮度，定下来后改回贴图
        hsv = nt.nodes.new("ShaderNodeHueSaturation")
        hsv.location = (100, 300)
        hsv.inputs["Saturation"].default_value = a["saturation"]
        hsv.inputs["Value"].default_value = a["brightness"]
        nt.links.new(color, hsv.inputs["Color"])
        color = hsv.outputs["Color"]
    nt.links.new(color, bsdf.inputs["Base Color"])

    h = find_map(a["textures"], a["name"], "H")
    n = find_map(a["textures"], a["name"], "N")
    if a["relief"] == "displace" and h:
        used.append("H（位移）")
        disp = nt.nodes.new("ShaderNodeDisplacement")
        disp.location = (250, -450)
        disp.inputs["Midlevel"].default_value = a["midlevel"]
        disp.inputs["Scale"].default_value = a["depth"]
        nt.links.new(image_node(nt, h, True, uv, -800, -600).outputs["Color"], disp.inputs["Height"])
        nt.links.new(disp.outputs["Displacement"], out.inputs["Displacement"])
        mat.displacement_method = "BOTH"
    elif n:
        used.append("N（法线，绿通道已反转）")
        sep = nt.nodes.new("ShaderNodeSeparateColor")
        sep.location = (-500, -300)
        nt.links.new(image_node(nt, n, True, uv, -800, -300).outputs["Color"], sep.inputs[0])
        inv = nt.nodes.new("ShaderNodeMath")
        inv.operation = "SUBTRACT"
        inv.inputs[0].default_value = 1.0
        inv.location = (-300, -350)
        nt.links.new(sep.outputs[1], inv.inputs[1])
        comb = nt.nodes.new("ShaderNodeCombineColor")
        comb.location = (-130, -300)
        nt.links.new(sep.outputs[0], comb.inputs[0])
        nt.links.new(inv.outputs[0], comb.inputs[1])
        nt.links.new(sep.outputs[2], comb.inputs[2])
        nm = nt.nodes.new("ShaderNodeNormalMap")
        nm.location = (50, -300)
        nt.links.new(comb.outputs[0], nm.inputs["Color"])
        nt.links.new(nm.outputs["Normal"], bsdf.inputs["Normal"])
    print(f"[material] {mat.name}：用到 {', '.join(used)}")
    return mat


def build_mesh(a, displaced):
    """按真实尺寸生成带 UV 的网格：UV 一个单位 = 一张贴图 = tile 米。位移需要足够密的网格（约 5 毫米一格）。"""
    tile = a["tile"]
    step = 0.005 if displaced else 0.05
    if a["shape"] == "wall":
        width, height = 3.0 * tile, 2.0 * tile
        nu, nv = int(width / step), int(height / step)
        pos = lambda u, v: (u * width - width / 2, 0.0, v * height)
    else:
        around = 4  # 一圈铺 4 张贴图，周长正好是整数张，接缝处连续
        width, height = around * tile, 2.0 * tile
        radius = width / (2 * math.pi)
        nu, nv = int(width / step), int(height / step)
        pos = lambda u, v: (radius * math.sin(u * 2 * math.pi), -radius * math.cos(u * 2 * math.pi), v * height)
    bm = bmesh.new()
    uvl = bm.loops.layers.uv.new("UVMap")
    closed = a["shape"] != "wall"
    cols = nu if closed else nu + 1
    verts = [[bm.verts.new(pos(i / nu, j / nv)) for i in range(cols)] for j in range(nv + 1)]
    for j in range(nv):
        for i in range(nu):
            i1 = (i + 1) % cols if closed else i + 1
            f = bm.faces.new((verts[j][i], verts[j][i1], verts[j + 1][i1], verts[j + 1][i]))
            f.smooth = True
            for loop, (du, dv) in zip(f.loops, ((0, 0), (1, 0), (1, 1), (0, 1))):
                loop[uvl].uv = ((i + du) / nu * width / tile, (j + dv) / nv * height / tile)
    mesh = bpy.data.meshes.new("Preview")
    bm.to_mesh(mesh)
    bm.free()
    obj = bpy.data.objects.new("Preview", mesh)
    bpy.context.scene.collection.objects.link(obj)
    print(f"[mesh] {a['shape']}：{width:.2f} × {height:.2f} 米，{nu * nv} 个面")
    return obj, width, height


def build_scene(a, obj, width, height):
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.samples = a["samples"]
    try:
        scene.cycles.use_denoising = True
    except Exception:
        pass
    w, h = [int(x) for x in a["size"].lower().split("x")]
    scene.render.resolution_x, scene.render.resolution_y, scene.render.resolution_percentage = w, h, 100
    # 颜色要和参考图直接比：用 Standard，不用 Filmic / AgX（它们会改颜色和对比）
    scene.view_settings.view_transform = "Standard"
    scene.render.image_settings.file_format = "PNG"

    # 地面
    bpy.ops.mesh.primitive_plane_add(size=60, location=(0, 0, 0))
    ground = bpy.context.active_object
    gm = bpy.data.materials.new("Ground")
    gm.diffuse_color = (0.35, 0.35, 0.35, 1)
    if gm.node_tree is None:
        gm.use_nodes = True
    gb = next((n for n in gm.node_tree.nodes if n.type == "BSDF_PRINCIPLED"), None)
    if gb:
        gb.inputs["Base Color"].default_value = (0.35, 0.35, 0.35, 1)
        gb.inputs["Roughness"].default_value = 1.0
    ground.data.materials.append(gm)

    # 太阳：yaw 是光来的水平方向（0 = 从相机这边照过去，正 = 偏右，负 = 偏左），pitch 是仰角
    sun = bpy.data.lights.new("Sun", "SUN")
    sun.energy = a["sun_strength"]
    sun.angle = math.radians(2.0)
    so = bpy.data.objects.new("Sun", sun)
    scene.collection.objects.link(so)
    so.rotation_euler = (math.radians(90 - a["sun_pitch"]), 0, math.radians(a["sun_yaw"]))

    # 天空：均匀的浅蓝环境光，暗部不死黑
    world = scene.world or bpy.data.worlds.new("World")
    scene.world = world
    if world.node_tree is None:
        world.use_nodes = True
    bg = next((n for n in world.node_tree.nodes if n.type == "BACKGROUND"), None)
    if bg:
        bg.inputs["Color"].default_value = (0.55, 0.68, 0.85, 1)
        bg.inputs["Strength"].default_value = 1.0

    # 相机：正对着物体，物体占画面高度约八成
    cam = bpy.data.cameras.new("Camera")
    cam.lens = 50
    co = bpy.data.objects.new("Camera", cam)
    scene.collection.objects.link(co)
    scene.camera = co
    span = max(height * 1.15, width / (2 if a["shape"] != "wall" else 1) * 1.15 * h / w)
    dist = span / (2 * math.tan(math.atan(cam.sensor_width / 2 / cam.lens) * min(1.0, h / w)))
    co.location = (0, -dist - width / (2 * math.pi), height * 0.5)
    co.rotation_euler = (math.radians(90), 0, 0)


def main():
    a = parse()
    bpy.ops.wm.read_factory_settings(use_empty=True)
    mat = build_material(a)
    displaced = mat.displacement_method != "BUMP" and a["relief"] == "displace"
    obj, width, height = build_mesh(a, displaced)
    obj.data.materials.append(mat)
    build_scene(a, obj, width, height)
    if a["save"]:
        bpy.ops.wm.save_as_mainfile(filepath=str(Path(a["save"]).resolve()))
        print(f"[save] {a['save']}")
    bpy.context.scene.render.filepath = str(Path(a["out"]).resolve())
    bpy.ops.render.render(write_still=True)
    print(f"[render] {a['out']}")


if __name__ == "__main__":
    main()
