# -*- coding: utf-8 -*-
"""把烘焙好的风格化贴图导入 UE，重建母材质 M_EnvSurface，按 materials.json 的 instances 建材质实例。

在编辑器 Python 里运行（或 UnrealEditor-Cmd -run=pythonscript ... -AllowCommandletRendering）。
只导入实例用到的贴图组（BC / N / ORM / H）；已有资产原地覆盖，引用保持有效。

可配置（环境变量）：
  MATERIAL_KIT       材料目录（Textures/Final 和 materials.json 所在），默认 <工程>/SourceArt/Environment/StylizedMaterials
  MATERIAL_CONTENT   贴图和材质实例放在哪个内容目录，默认 /Game/Environment/StylizedMaterials
  MATERIAL_DEFAULT   母材质的默认贴图组（materials.json 里 maps 的名字），默认取第一个实例的 maps
依赖：build_env_surface.py、style_lib.py（同目录）；母材质用到的工程资产见 build_env_surface.py 开头。
"""
import json
import os
import sys
from pathlib import Path

import unreal

HERE = Path(__file__).resolve().parent
PROJECT = Path(unreal.Paths.convert_relative_path_to_full(unreal.Paths.project_dir()))
sys.path.insert(0, str(HERE))
import importlib  # noqa: E402

import build_env_surface as ENV  # noqa: E402
import style_lib  # noqa: E402

importlib.reload(style_lib)
importlib.reload(ENV)

ROOT = Path(os.environ.get('MATERIAL_KIT') or PROJECT / 'SourceArt/Environment/StylizedMaterials')
FINAL = ROOT / 'Textures' / 'Final'
KIT = os.environ.get('MATERIAL_CONTENT') or '/Game/Environment/StylizedMaterials'
ENV.TEX_DIR = f'{KIT}/Textures'  # 母材质的默认贴图从这里取
TOOLS = unreal.AssetToolsHelpers.get_asset_tools()
EAL = unreal.EditorAssetLibrary
MEL = unreal.MaterialEditingLibrary
TCS = unreal.TextureCompressionSettings

# 后缀 → (sRGB, 压缩方式)
# 后缀 → 贴图该有的设置。导入后逐项显式设置、读回核对，不依赖引擎导入时的自动识别：
# 新贴图第一次导入时引擎按像素自动识别法线贴图并弹通知，通知上的「恢复」会把它改回普通贴图（开 sRGB、默认压缩），
# 法线就坏了；识别没有开关，所以这里每次都按后缀设全，预览脚本存盘前再核对一遍（check_textures）
TG = unreal.TextureGroup
KINDS = {
    'BC': dict(srgb=True, compression_settings=TCS.TC_DEFAULT, lod_group=TG.TEXTUREGROUP_WORLD),
    'N': dict(srgb=False, compression_settings=TCS.TC_NORMALMAP, lod_group=TG.TEXTUREGROUP_WORLD_NORMAL_MAP, flip_green_channel=False),  # 烘焙时已是 DirectX 约定
    'ORM': dict(srgb=False, compression_settings=TCS.TC_MASKS, lod_group=TG.TEXTUREGROUP_WORLD),
    'H': dict(srgb=False, compression_settings=TCS.TC_MASKS, lod_group=TG.TEXTUREGROUP_WORLD),
}
# 贴图后缀 → 母材质参数名
PARAMS = {'BC': 'BaseColorTex', 'N': 'NormalTex', 'ORM': 'ORMTex', 'H': 'HeightTex'}
# 覆盖层（苔藓、积雪、灰尘）的贴图参数：实例配置里写 "overlay": "<贴图组名>" 就设这四张并打开 UseOverlay
OVERLAY_PARAMS = {'BC': 'OverlayBaseColorTex', 'N': 'OverlayNormalTex', 'ORM': 'OverlayORMTex', 'H': 'OverlayHeightTex'}


def import_texture(stem, kind):
    name = f'{stem}_{kind}'
    src = FINAL / f'{name}.png'
    if not src.exists():
        raise RuntimeError(f'缺少贴图 {src}，先跑 build_maps.py / build_composite.py')
    task = unreal.AssetImportTask()
    task.set_editor_property('filename', str(src))
    task.set_editor_property('destination_path', f'{KIT}/Textures')
    task.set_editor_property('destination_name', name)
    task.set_editor_property('replace_existing', True)
    task.set_editor_property('automated', True)
    task.set_editor_property('save', False)
    TOOLS.import_asset_tasks([task])
    tex = unreal.load_asset(f'{KIT}/Textures/{name}')
    fix_texture(tex, kind)
    EAL.save_loaded_asset(tex)
    return tex


def texture_issues(tex, kind):
    """贴图实际设置和该有的不一样的项：[(属性, 实际, 应为)]"""
    return [(k, tex.get_editor_property(k), v) for k, v in KINDS[kind].items() if tex.get_editor_property(k) != v]


def fix_texture(tex, kind):
    """按后缀设全、读回核对；核对不过直接报错（宁可停下也不存一张设置错的贴图）"""
    for k, v in KINDS[kind].items():
        tex.set_editor_property(k, v)
    bad = texture_issues(tex, kind)
    if bad:
        raise RuntimeError(f'{tex.get_name()} 设置没生效：{bad}')
    unreal.log('[StylizedMaterials] 贴图 ' + tex.get_name() + '：' + '，'.join(f'{k}={v}' for k, v in KINDS[kind].items()))


def check_textures(stems=None):
    """存盘前复查这些贴图组（T_Stylized_<名>）的设置，被改过的改回来（比如有人点了法线识别通知上的「恢复」）。
    stems 为空时查贴图目录下所有 <组名>_<后缀> 的贴图。返回改正了几张"""
    if stems is None:
        names = {p.rsplit('/', 1)[-1].split('.')[0] for p in EAL.list_assets(f'{KIT}/Textures', recursive=False)}
        stems = sorted({n.rsplit('_', 1)[0] for n in names if n.rsplit('_', 1)[-1] in KINDS})
    fixed = 0
    for stem in stems:
        for kind in KINDS:
            path = f'{KIT}/Textures/{stem}_{kind}'
            if not EAL.does_asset_exist(path):
                continue
            tex = unreal.load_asset(path)
            bad = texture_issues(tex, kind)
            if bad:
                unreal.log_warning(f'[StylizedMaterials] {tex.get_name()} 设置被改过：{bad}，改回')
                fix_texture(tex, kind)
                EAL.save_loaded_asset(tex)
                fixed += 1
    return fixed


TOON_DIR = ENV.SURFACE_PROFILE.rsplit('/', 1)[0]  # 实例自己的 Toon Profile 和 TP_Surface 放一起


def toon_profile(name, cfg):
    """实例自己的 Toon Profile（Substrate NPR 明暗）：TP_<名>，每次按配置重写。
    diffuse_ramp / specular_ramp：[[横轴, [r, g, b] 或灰度], ...]，横轴是 N·L × 0.5 + 0.5（0.5 = 明暗交界）；
    其余键是 FToonProfileStruct 的同名属性（如 diffuse_indirect_scale）。"""
    path = f'{TOON_DIR}/TP_{name}'
    tp = unreal.load_asset(path) if EAL.does_asset_exist(path) else TOOLS.create_asset(
        f'TP_{name}', TOON_DIR, unreal.ToonProfile, unreal.ToonProfileFactory())
    st = tp.get_editor_property('settings')
    for k, v in cfg.items():
        if k.startswith('_'):
            continue
        if k.endswith('_ramp'):
            v = ENV._ramp([(t, tuple(c) if isinstance(c, list) else c) for t, c in v])
        st.set_editor_property(k, v)
    tp.set_editor_property('settings', st)
    EAL.save_loaded_asset(tp)
    return tp


def instance(name, cfg):
    path = f'{KIT}/Materials'
    full = f'{path}/MI_Stylized_{name}'
    mi = unreal.load_asset(full) if EAL.does_asset_exist(full) else TOOLS.create_asset(
        f'MI_Stylized_{name}', path, unreal.MaterialInstanceConstant, unreal.MaterialInstanceConstantFactoryNew())
    # "displaced": true 用置换版母材质（Nanite 曲面细分，表面真的鼓出来；配合关掉视差 UseParallax）
    parent = ENV.NAME_DISPLACED if cfg.get('displaced') else ENV.NAME
    MEL.set_material_instance_parent(mi, unreal.load_asset(f'{ENV.PATH}/{parent}'))
    MEL.clear_all_material_instance_parameters(mi)  # 配置里删掉的覆盖项不留在实例上
    for kind, param in PARAMS.items():
        MEL.set_material_instance_texture_parameter_value(mi, param, import_texture(f"T_Stylized_{cfg['maps']}", kind))
    if cfg.get('overlay'):
        for kind, param in OVERLAY_PARAMS.items():
            MEL.set_material_instance_texture_parameter_value(mi, param, import_texture(f"T_Stylized_{cfg['overlay']}", kind))
        MEL.set_material_instance_static_switch_parameter_value(mi, 'UseOverlay', True)
    for k, v in cfg.get('switches', {}).items():
        MEL.set_material_instance_static_switch_parameter_value(mi, k, bool(v))
    for k, v in cfg.get('scalars', {}).items():
        MEL.set_material_instance_scalar_parameter_value(mi, k, float(v))
    for k, v in cfg.get('vectors', {}).items():
        MEL.set_material_instance_vector_parameter_value(mi, k, unreal.LinearColor(*v, 1.0))
    if 'toon_profile' in cfg:
        MEL.set_material_instance_toon_profile_parameter_value(mi, 'ToonProfile', toon_profile(name, cfg['toon_profile']))
    MEL.update_material_instance(mi)
    EAL.save_loaded_asset(mi)
    return mi


def build(names=None):
    cfg = None
    for p in (ROOT / 'materials.json', ROOT / 'Scripts' / 'materials.json'):
        if p.exists():
            cfg = json.loads(p.read_text(encoding='utf-8'))
            break
    if cfg is None:
        raise RuntimeError(f'{ROOT} 下没有 materials.json：用环境变量 MATERIAL_KIT 指定材料目录')
    insts = cfg['instances']
    default = 'T_Stylized_' + (os.environ.get('MATERIAL_DEFAULT') or next(iter(insts.values()))['maps'])
    for kind in PARAMS:  # 母材质的默认贴图要先存在
        import_texture(default, kind)
    ENV.build(default)
    wanted = names or list(insts)
    if any(insts[n].get('displaced') for n in wanted):  # 置换版母材质只在有实例用到时才建（编译慢）
        ENV.build(default, displaced=True)
    out = {}
    for n in names or list(insts):
        out[n] = instance(n, insts[n])
    unreal.log('[StylizedMaterials] ' + ', '.join(mi.get_path_name() for mi in out.values()))
    return out


if __name__ == '__main__':
    build()
