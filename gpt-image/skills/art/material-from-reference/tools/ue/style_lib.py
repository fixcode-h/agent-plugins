# -*- coding: utf-8 -*-
"""材质脚本的公共部分：建节点的小工具，以及所有卡通母材质共用的两段——统一调色（MF_StyleGrade）和 Toon 明暗（Toon BSDF + Toon Profile）。

规范见 docs/rendering/material-standard.md。只被别的脚本 import，自己不建任何资产。
用法（编辑器 Python）：
    import sys, unreal
    sys.path.insert(0, '<style_lib.py 所在的目录>')
    import style_lib as S
"""
import unreal

ROOT = '/Game/Rendering'
STYLE_MPC = ROOT + '/Style/MPC_Style'
STYLE_GRADE = ROOT + '/Functions/MF_StyleGrade'
FUR_SHEEN = ROOT + '/Functions/MF_FurSheen'
TOON_PROFILE = ROOT + '/Toon/TP_Fluff'    # 角色、道具
SCENE_PROFILE = ROOT + '/Toon/TP_Scene'   # 环境（地面）

MEL = unreal.MaterialEditingLibrary
EAL = unreal.EditorAssetLibrary
TOOLS = unreal.AssetToolsHelpers.get_asset_tools()

# 全局风格参数（MPC_Style）：名字 → 默认值。默认值都是「不改变画面」，场景想整体偏色 / 加粗描边时改这里的值
STYLE_SCALARS = {
    'Saturation': 1.0,          # 所有卡通材质底色的饱和度倍率
    'SheenScale': 1.0,          # 所有角色绒光的强度倍率
    'OutlineWidthScale': 1.0,   # 所有描边的粗细倍率
}
STYLE_VECTORS = {
    'Tint': (1.0, 1.0, 1.0),          # 乘在所有卡通材质底色上
    'OutlineTint': (1.0, 1.0, 1.0),   # 乘在所有描边颜色上
}


def fresh(name, path, cls, factory):
    """已存在：材质 / 材质函数原地清空节点重建（引用它的材质实例保持有效）；其他类型直接复用。不存在：新建。"""
    full = '%s/%s' % (path, name)
    if EAL.does_asset_exist(full):
        asset = unreal.load_asset(full)
        if isinstance(asset, unreal.Material):
            MEL.delete_all_material_expressions(asset)
        elif isinstance(asset, unreal.MaterialFunction):
            MEL.delete_all_material_expressions_in_function(asset)
        return asset
    return TOOLS.create_asset(name, path, cls, factory)


def material(name, path):
    return fresh(name, path, unreal.Material, unreal.MaterialFactoryNew())


def node(owner, cls, x, y, is_function=False, **props):
    if is_function:
        e = MEL.create_material_expression_in_function(owner, cls, x, y)
    else:
        e = MEL.create_material_expression(owner, cls, x, y)
    for k, v in props.items():
        e.set_editor_property(k, v)
    return e


def link(a, a_out, b, b_in):
    if not MEL.connect_material_expressions(a, a_out, b, b_in):
        raise RuntimeError('connect failed: %s.%s -> %s.%s' % (a.get_name(), a_out, b.get_name(), b_in))


def scalar(owner, name, value, x, y, group, desc=None, lo=None, hi=None):
    """标量参数。desc 第一行是工具里显示的中文名，后面是说明"""
    e = node(owner, unreal.MaterialExpressionScalarParameter, x, y, parameter_name=name, default_value=value, group=group)
    if desc:
        e.set_editor_property('desc', desc)
    if lo is not None:
        e.set_editor_property('slider_min', lo)
        e.set_editor_property('slider_max', hi)
    return e


def vector(owner, name, color, x, y, group, desc=None):
    e = node(owner, unreal.MaterialExpressionVectorParameter, x, y, parameter_name=name, default_value=color, group=group)
    if desc:
        e.set_editor_property('desc', desc)
    return e


def style_param(owner, name, x, y, is_function=False):
    """读 MPC_Style 的一个全局参数。颜色参数只取 RGB（集合参数输出 4 维，直接和 3 维颜色相乘会报类型错）"""
    e = node(owner, unreal.MaterialExpressionCollectionParameter, x, y, is_function, collection=unreal.load_asset(STYLE_MPC))
    e.set_editor_property('parameter_name', name)
    if name in STYLE_VECTORS:
        rgb = node(owner, unreal.MaterialExpressionComponentMask, x + 200, y, is_function, r=True, g=True, b=True, a=False)
        link(e, '', rgb, '')
        return rgb
    return e


def grade(m, base, x, y, group, saturation=1.0, base_out=''):
    """统一调色：底色过 MF_StyleGrade（本材质的 Saturation 参数 × 全局饱和度，再乘全局色调）。所有卡通母材质的底色都要过这一步。"""
    call = node(m, unreal.MaterialExpressionMaterialFunctionCall, x, y)
    call.set_material_function(unreal.load_asset(STYLE_GRADE))
    link(base, base_out, call, 'BaseColor')
    sat = scalar(m, 'Saturation', saturation, x - 250, y + 120, group, '饱和度\n底色的鲜艳程度，1 为原样；写实贴图在暖阳下偏艳时调低', 0.0, 1.5)
    link(sat, '', call, 'Saturation')
    return call


def toon_slab(m, base, x, y, group, rough=0.8, spec=0.3, emissive=None, profile=TOON_PROFILE):
    """Toon 明暗：Substrate Toon BSDF + Toon Profile 参数，接到材质输出。base 应该已经过 grade()。
    spec 传 None 时不接高光（用节点默认值）；profile 传 None 时参数留空（用引擎默认的明暗）。"""
    t = node(m, unreal.MaterialExpressionSubstrateToonBSDF, x, y)
    link(base, '', t, 'BaseColor')
    link(scalar(m, 'Roughness', rough, x - 300, y + 150, group, '粗糙度\n越大高光越散越弱', 0.2, 1.0), '', t, 'Roughness')
    if spec is not None:
        link(scalar(m, 'Specular', spec, x - 300, y + 250, group, '高光\n高光强度', 0.0, 1.0), '', t, 'Specular')
    if emissive is not None:
        link(emissive, '', t, 'EmissiveColor')
    tpp = node(m, unreal.MaterialExpressionSubstrateToonProfileParameter, x - 300, y + 380, parameter_name='ToonProfile', group=group)
    if profile:
        tpp.set_editor_property('toon_profile', unreal.load_asset(profile))
    link(tpp, '', t, 'ToonProfile')
    MEL.connect_material_property(t, '', unreal.MaterialProperty.MP_FRONT_MATERIAL)
    return t


def finish(m):
    MEL.recompile_material(m)
    EAL.save_loaded_asset(m)
    return m
