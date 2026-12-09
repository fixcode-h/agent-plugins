"""
检查 ChatGPT 给的 .blend 能不能直接进引擎：UV、材质槽、n-gon、重复顶点、非流形、未应用的变换和修改器、
通用名字、重叠摆放、拼接点。只读，不改文件。

用法（任选一种）：
  blender -b 模型.blend --python blendcheck.py            # 命令行，检查打开的文件
  blender -b 模型.blend --python blendcheck.py -- --json  # 输出 JSON
  在 Blender 插件的 blender_python 里：exec(open(r"<这个文件>").read())  # 检查当前场景所在的文件
"""
import bpy
import collections
import json
import re
import sys

import bmesh
from mathutils import kdtree

GENERIC = re.compile(r"^(Body|Details|Trim|Cube|Cylinder|Plane|Mesh|Object|Sphere|Substructure|Subbase)(\.\d+)?$", re.I)


def mesh_stats(o):
    bm = bmesh.new()
    bm.from_mesh(o.data)
    nonmanifold = sum(1 for e in bm.edges if not e.is_manifold)
    ngons = sum(1 for f in bm.faces if len(f.verts) > 4)
    kd = kdtree.KDTree(len(bm.verts))
    for i, v in enumerate(bm.verts):
        kd.insert(v.co, i)
    kd.balance()
    dup = sum(1 for v in bm.verts if len(kd.find_range(v.co, 1e-5)) > 1)
    tris = sum(len(f.verts) - 2 for f in bm.faces)
    flipped = nonmanifold == 0 and len(bm.faces) > 0 and bm.calc_volume(signed=True) < 0
    bm.free()
    used = {p.material_index for p in o.data.polygons}
    return {
        "tris": tris,
        "nonmanifold": nonmanifold,
        "ngons": ngons,
        "dupVerts": dup,
        "flipped": flipped,
        "uv": len(o.data.uv_layers),
        "slots": len(o.material_slots),
        "slotsUsed": len(used),
    }


def check():
    out = {"file": bpy.data.filepath, "scenes": [], "issues": [], "meshes": {}}
    meshes = [o for o in bpy.data.objects if o.type == "MESH"]
    out["counts"] = {
        "objects": len(bpy.data.objects),
        "meshes": len(meshes),
        "empties": sum(1 for o in bpy.data.objects if o.type == "EMPTY"),
        "materials": len(bpy.data.materials),
        "images": len(bpy.data.images),
        "tris": 0,
    }
    for s in bpy.data.scenes:
        out["scenes"].append({"name": s.name, "objects": len(s.objects), "unit": s.unit_settings.system, "scale": s.unit_settings.scale_length})
    if len(bpy.data.scenes) > 1:
        out["issues"].append(f"有 {len(bpy.data.scenes)} 个场景：导出 / 导入时只会带当前场景，确认要的部件在哪个场景")
    agg = collections.Counter()
    for o in meshes:
        st = mesh_stats(o)
        out["meshes"][o.name] = st
        out["counts"]["tris"] += st["tris"]
        if not st["uv"]:
            agg["noUV"] += 1
        if st["slots"] - st["slotsUsed"] > 2:
            agg["extraSlots"] += 1
        if st["ngons"]:
            agg["ngons"] += 1
        if st["dupVerts"]:
            agg["dup"] += 1
        if st["nonmanifold"]:
            agg["open"] += 1
        if st["flipped"]:
            agg["flipped"] += 1
        if any(abs(v - 1) > 1e-4 for v in o.scale) or any(abs(r) > 1e-4 for r in o.rotation_euler):
            agg["xform"] += 1
        if o.modifiers:
            agg["mods"] += 1
        if GENERIC.match(o.name):
            agg["generic"] += 1
    n = len(meshes)
    msg = {
        "noUV": "没有 UV（贴图、烘焙、引擎光照贴图都要用）",
        "extraSlots": "挂着一大串用不到的材质槽（每个槽在引擎里是一个材质 / 一次绘制）",
        "ngons": "有 n-gon（五边以上的面，导出三角化后容易出黑斑、倒角出错）",
        "dup": "有重合的重复顶点（没合并，接缝处会裂光、法线不连续）",
        "open": "有非流形边（开口的面片，引擎里背面看不见）",
        "flipped": "法线朝里",
        "xform": "缩放 / 旋转没应用",
        "mods": "修改器没应用（导出时要勾「应用修改器」，不然倒角丢了）",
        "generic": "名字是通用名（Body.001、Trim 之类），进引擎后分不清是哪个部件",
    }
    for k, v in agg.items():
        out["issues"].append(f"{v}/{n} 个网格{msg[k]}")
    # 同一个集合实例摆在同一个位置：重叠，渲染会闪。后台模式下没显示过的场景 matrix_world 没算，
    # 摆放用的实例空物体一般不带父级，直接比位置和朝向
    seen = collections.Counter()
    for o in bpy.data.objects:
        if o.instance_type == "COLLECTION" and o.instance_collection and not o.parent:
            pose = tuple(round(v, 3) for v in (*o.location, *o.rotation_euler))
            seen[(o.users_scene[0].name if o.users_scene else "", o.instance_collection.name, pose[:3], pose)] += 1
    dups = [f"{k[0]} 里的 {k[1]} @ {k[2]}（{v} 个）" for k, v in seen.items() if v > 1]
    if dups:
        out["issues"].append("重叠摆放（同一件放了两次）：" + "；".join(dups[:8]))
    # 贴图：没打包的外部贴图，换台机器就丢；一张贴图都没有时一比一还原的花纹多半没做出来
    imgs = [i for i in bpy.data.images if i.source == "FILE"]
    unpacked = [i.name for i in imgs if not i.packed_file]
    if unpacked:
        out["issues"].append(f"{len(unpacked)} 张贴图没打包进 .blend（{'、'.join(unpacked[:5])}）：File → External Data → Pack Resources")
    if not imgs:
        out["issues"].append("没有任何贴图：只有纯色材质，图上的花纹、砖缝、木纹之类没做出来（要求过由 ChatGPT 生成贴图）")
    snaps = [o.name for o in bpy.data.objects if o.type == "EMPTY" and re.match(r"(SNAP|SOCKET|ATTACH)", o.name, re.I)]
    if snaps and not any(s.upper().startswith("SOCKET_") for s in snaps):
        out["issues"].append(f"拼接点空物体 {len(snaps)} 个（{snaps[0]} 等）：UE 只认 SOCKET_ 开头、挂在网格下面的空物体，导入前要改名")
    if not any(o.name.upper().startswith(("UCX_", "UBX_", "UCP_")) for o in meshes):
        out["issues"].append("没有碰撞体（UCX_ 开头的凸包网格）：进 UE 会用自动简单碰撞，赛道、台阶这类要自己做")
    return out


def main():
    r = check()
    if "--json" in sys.argv:
        print(json.dumps(r, ensure_ascii=False))
        return
    c = r["counts"]
    print(f"文件：{r['file']}")
    print(f"场景：{'、'.join(s['name'] for s in r['scenes'])}")
    print(f"物体 {c['objects']}（网格 {c['meshes']}、空物体 {c['empties']}），材质 {c['materials']}，贴图 {c['images']}，三角面 {c['tris']}")
    print("问题：" if r["issues"] else "没发现问题")
    for i in r["issues"]:
        print(" - " + i)


main()
