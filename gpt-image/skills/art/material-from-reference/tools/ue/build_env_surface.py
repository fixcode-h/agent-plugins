# -*- coding: utf-8 -*-
"""M_EnvSurface：环境贴图表面的母材质（风格化墙面、地面、屋顶、木板……）。可平铺，放到任意大小的面上。

贴图：基础色 BaseColorTex、法线 NormalTex、ORM（R = AO，G = 粗糙度，B = 金属度）、高度 HeightTex（白 = 高）。
由 SourceArt/Environment/StylizedMaterials/Scripts 的 build_maps.py（单层）/ build_composite.py（多层离线合成）烘焙。

铺法（静态开关 UseWorldUV）：
  开（默认）：按世界坐标铺，一张贴图覆盖 TileSize 厘米；按面的朝向选投影轴（墙面竖着铺、地面平铺），
              不依赖网格 UV，墙多大、怎么缩放，砖都一样大，相邻的墙能接上。
  关：用网格 UV × Tiling（TilingU 只乘横向，UV 绕一圈的圆柱填 周长 / 高度）。
视差（静态开关 UseParallax）：沿视线在高度图里找真实的表面（视差遮蔽），凹处陷下去、断面露出侧壁；
  再朝太阳方向走一遍得到自阴影（高处在低处投的影子），压进底色。ParallaxDepth = 整个高度范围的深度占一张贴图边长的比例，
  要和烘焙法线时用的深度一致（composites 的 depth）。
法线：贴图是切线空间（DirectX），在材质里按上面的铺法转成世界空间输出（材质的「切线空间法线」关闭）。
底色过 MF_StyleGrade，明暗用 Toon BSDF + TP_Surface（见 surface_profile()；规范见 docs/rendering/material-standard.md）。
Toon BSDF 没有 AO 输入，AO 和自阴影都乘进底色。
覆盖层（静态开关 UseOverlay，默认关）：苔藓 / 积雪 / 灰尘这类长在表面上的东西单独一套贴图（Overlay*Tex），
  按结构层高度（低处先长）、覆盖层自身高度、大尺度噪声、朝上程度算遮罩，覆盖量 OverlayAmount；长满的缝在视差里被填平。

在编辑器 Python 里 import 后调用 build()；重跑时原地重建节点，材质实例保持有效。

依赖的工程资产（换工程时要先有，或改下面的路径）：
  MF_StyleGrade、MPC_Style（style_lib.py 的统一调色，规范见 docs/rendering/material-standard.md）
  MACRO_NOISE：一张可平铺的块状噪声贴图（用 G 通道），大尺度变化用；没有就随便给一张平铺的灰度噪声
  渲染设置：Substrate 开启（Toon BSDF 是 Substrate 节点）
"""
import unreal

import style_lib as S
from style_lib import link, node, scalar, vector

PATH = '/Game/Rendering/Materials'
NAME = 'M_EnvSurface'
NAME_DISPLACED = 'M_EnvSurface_Displaced'
DISPLACE_MAX = 30.0  # 置换版的最大置换（cm，材质属性）；实际置换由实例参数 DisplacementDepth 决定，不超过它
TEX_DIR = '/Game/Environment/StylizedMaterials/Textures'
ST = unreal.MaterialSamplerType
CT = unreal.CustomMaterialOutputType

G_SURF, G_UV, G_POM, G_MACRO, G_OVL = '1 表面', '2 铺法', '3 视差', '4 大尺度变化', '5 覆盖层'
MACRO_NOISE = '/Game/Rendering/Textures/T_FurClumpNoise'  # 可平铺的块状噪声，G 通道（雪地 M_SnowGround 也用它）

SURFACE_PROFILE = '/Game/Rendering/Toon/TP_Surface'

# 明暗曲线的横轴是半兰伯特 N·L × 0.5 + 0.5（引擎 SubstrateToonBSDF.ush，卡通漫反射不再乘 N·L，明暗完全由曲线给）：
# 0.5 是明暗交界线。整条曲线接近真实的漫反射（平滑、没有色阶），背光面留一点偏蓝的底，
# 这样法线里的倒角、断面、抹痕在受光面都有连续的明暗；要更卡通就把中段压成台阶。
SURFACE_RAMP = [
    (0.00, (0.13, 0.12, 0.15)),
    (0.45, (0.17, 0.16, 0.19)),
    (0.55, (0.32, 0.31, 0.33)),
    (0.70, (0.58, 0.58, 0.60)),
    (0.85, (0.84, 0.84, 0.85)),
    (1.00, (1.00, 1.00, 1.00)),
]

# 世界坐标铺法的投影：取法线分量最大的轴。墙面 U 沿水平方向、V 朝下（贴图不会倒）；地面 / 顶面 U = X、V = Y。
# T、B 是贴图 U、V 增大的世界方向（法线贴图按它们转到世界空间）。
AXIS_HLSL = '''
float3 a = abs(Nrm);
float3 T, B;
if (a.z >= a.x && a.z >= a.y) { T = float3(1, 0, 0); B = float3(0, 1, 0); }
else if (a.x >= a.y)          { T = float3(0, 1, 0); B = float3(0, 0, -1); }
else                          { T = float3(1, 0, 0); B = float3(0, 0, -1); }
'''

# 视差遮蔽 + 自阴影。Vw / Lw：世界空间里指向相机 / 太阳的方向；T、B、N：贴图 U、V 方向和面法线（世界空间）。
# 返回 (视差后的 UV, 受光比例：1 = 没被挡，0 = 全在影子里)
POM_HLSL = '''
float3 Vt = normalize(float3(dot(Vw, T), dot(Vw, B), dot(Vw, N)));
float2 dx = ddx(UV), dy = ddy(UV);
float2 maxOff = -Vt.xy / max(Vt.z, 0.3) * Depth;
int Steps = (int)lerp(40.0, 12.0, saturate(Vt.z));
float stepT = 1.0 / Steps;
float t = 0.0, prevT = 0.0;
float h = max(Tex.SampleGrad(TexSampler, UV, dx, dy).r, Fill), prevH = h;
for (int i = 0; i < Steps; i++)
{
    if (1.0 - t <= h) break;
    prevT = t; prevH = h;
    t += stepT;
    h = max(Tex.SampleGrad(TexSampler, UV + maxOff * t, dx, dy).r, Fill);
}
float a = (1.0 - prevT) - prevH;
float b = h - (1.0 - t);
float tt = (a + b) > 1e-5 ? lerp(prevT, t, saturate(a / (a + b))) : t;
float2 uvh = UV + maxOff * tt;
float hh = 1.0 - tt;

float3 Lt = float3(dot(Lw, T), dot(Lw, B), dot(Lw, N));
float occ = 0.0;
if (Lt.z > 0.02)
{
    Lt = normalize(Lt);
    float2 lOff = Lt.xy / max(Lt.z, 0.15) * Depth;
    float span = 1.0 - hh;
    const int M = 20;
    for (int j = 1; j <= M; j++)
    {
        float s = span * (float)j / (float)M;
        float sh = max(Tex.SampleGrad(TexSampler, uvh + lOff * s, dx, dy).r, Fill);
        occ = max(occ, saturate((sh - (hh + s) - 0.01) * Hardness));
    }
    occ *= saturate(Lt.z * 6.0);
}
return float3(uvh, 1.0 - occ);
'''


# 覆盖层遮罩：结构层越低越容易长（像积雪 / 苔藓先填进缝里），覆盖层自己的高度让边缘有毛刺感，
# 大尺度噪声打散，朝上的面多长一些。按高度比较做过渡（不是线性渐变）。Amount = 0 时完全没有
OVERLAY_HLSL = '''
float baseH = Tex.SampleGrad(TexSampler, UV, DX, DY).r;
float level = Amount + (Noise - 0.5) * NoiseStrength + saturate(Nrm.z) * UpFacing;
float surf = level + (OvH - 0.5) * Thickness;
return Amount <= 0.0 ? 0.0 : saturate((surf - baseH) * Sharpness + 0.5);
'''


def _ramp(keys):
    rc = unreal.RuntimeCurveLinearColor()
    curves = rc.get_editor_property('color_curves')
    for ch in range(4):
        c = curves[ch]
        for t, v in keys:
            c.add_key(t, 1.0 if ch == 3 else (v[ch] if isinstance(v, tuple) else v))
        curves[ch] = c
    rc.set_editor_property('color_curves', curves)
    return rc


def surface_profile():
    """TP_Surface：贴图表面（M_EnvSurface）用的 Toon Profile，曲线见 SURFACE_RAMP。
    和母材质一样由本脚本管理：每次重建都按 SURFACE_RAMP 重写，要调就改上面的表再重跑。"""
    if S.EAL.does_asset_exist(SURFACE_PROFILE):
        tp = unreal.load_asset(SURFACE_PROFILE)
    else:
        tp = S.TOOLS.create_asset('TP_Surface', '/Game/Rendering/Toon', unreal.ToonProfile, unreal.ToonProfileFactory())
    st = tp.get_editor_property('settings')
    st.set_editor_property('diffuse_ramp', _ramp(SURFACE_RAMP))
    st.set_editor_property('specular_ramp', _ramp([(0.0, 0.0), (1.0, 0.0)]))
    st.set_editor_property('diffuse_indirect_scale', 1.0)
    st.set_editor_property('specular_indirect_scale', 0.0)
    tp.set_editor_property('settings', st)
    S.EAL.save_loaded_asset(tp)
    return SURFACE_PROFILE


def _custom(m, x, y, desc, code, out_type, inputs):
    """Custom 节点。inputs：[(输入名, 源节点, 源输出名)]"""
    e = node(m, unreal.MaterialExpressionCustom, x, y)
    e.set_editor_property('description', desc)
    e.set_editor_property('code', code)
    e.set_editor_property('output_type', out_type)
    pins = []
    for name, _, _ in inputs:
        ci = unreal.CustomInput()
        ci.set_editor_property('input_name', name)
        pins.append(ci)
    e.set_editor_property('inputs', pins)
    for name, src, out in inputs:
        link(src, out, e, name)
    return e


def _mul(m, a, b, x, y, a_out='', b_out=''):
    e = node(m, unreal.MaterialExpressionMultiply, x, y)
    link(a, a_out, e, 'A')
    link(b, b_out, e, 'B')
    return e


def _switch(m, name, default, desc, on, off, x, y, group, on_out='', off_out=''):
    e = node(m, unreal.MaterialExpressionStaticSwitchParameter, x, y, parameter_name=name, default_value=default, group=group)
    e.set_editor_property('desc', desc)
    link(on, on_out, e, 'True')
    link(off, off_out, e, 'False')
    return e


def _one_minus_lerp(m, value, amount, x, y, value_out=''):
    """lerp(1, value, amount)：把一个压暗系数按比例生效"""
    e = node(m, unreal.MaterialExpressionLinearInterpolate, x, y, const_a=1.0)
    link(value, value_out, e, 'B')
    link(amount, '', e, 'Alpha')
    return e


def _sample(m, name, default, sampler, uv, ddx, ddy, x, y, desc, group=G_SURF):
    """贴图采样。mip 用视差之前的 UV 求导：视差后的 UV 在断面处不连续，直接求导会在边缘采到最小的 mip，出一圈杂线"""
    e = node(m, unreal.MaterialExpressionTextureSampleParameter2D, x, y, parameter_name=name, sampler_type=sampler, group=group)
    e.set_editor_property('texture', unreal.load_asset(default))
    e.set_editor_property('desc', desc)
    e.set_editor_property('mip_value_mode', unreal.TextureMipValueMode.TMVM_DERIVATIVE)
    link(uv, '', e, 'UVs')
    link(ddx, '', e, 'DDX(UVs)')
    link(ddy, '', e, 'DDY(UVs)')
    return e


def build(default='T_Stylized_RedBrick', displaced=False):
    """displaced=True 建置换版 M_EnvSurface_Displaced：Nanite 曲面细分 + 置换，表面真的鼓出来（轮廓、自投影都有），
    视差只给不置换的版本用。曲面细分是材质级属性、不能按实例开关，所以分成两个母材质，普通版不为细分付开销"""
    m = S.material(NAME_DISPLACED if displaced else NAME, PATH)
    m.set_editor_property('tangent_space_normal', False)
    VT = unreal.MaterialVectorCoordTransform
    VS = unreal.MaterialVectorCoordTransformSource

    n_ws = node(m, unreal.MaterialExpressionVertexNormalWS, -4700, 900)

    # ---- 铺法：UV 和贴图方向 T、B（世界空间）----
    # 网格 UV
    uv0 = node(m, unreal.MaterialExpressionTextureCoordinate, -4700, -200)
    tiling = scalar(m, 'Tiling', 1.0, -4700, -100, G_UV, '平铺次数（网格 UV）\n不按世界坐标铺时，UV 乘的次数', 0.05, 16.0)
    tu = scalar(m, 'TilingU', 1.0, -4700, 0, G_UV, '横向平铺倍率（网格 UV）\n只乘在 U 上；UV 绕一圈的圆柱填 周长 / 高度', 0.1, 8.0)
    tuv = node(m, unreal.MaterialExpressionAppendVector, -4500, 0)
    link(tu, '', tuv, 'A')
    link(node(m, unreal.MaterialExpressionConstant, -4700, 90, r=1.0), '', tuv, 'B')
    uv_mesh = _mul(m, _mul(m, uv0, tiling, -4500, -150), tuv, -4350, -100)

    def tangent_axis(vec, y):
        c = node(m, unreal.MaterialExpressionConstant3Vector, -4700, y, constant=unreal.LinearColor(*vec, 0))
        t = node(m, unreal.MaterialExpressionTransform, -4500, y, transform_source_type=VS.TRANSFORMSOURCE_TANGENT, transform_type=VT.TRANSFORM_WORLD)
        link(c, '', t, '')
        nz = node(m, unreal.MaterialExpressionNormalize, -4350, y)
        link(t, '', nz, '')
        return nz

    t_mesh = tangent_axis((1, 0, 0), 200)
    b_mesh = tangent_axis((0, 1, 0), 320)

    # 世界坐标
    wp = node(m, unreal.MaterialExpressionWorldPosition, -4700, 500)
    size = scalar(m, 'TileSize', 300.0, -4700, 650, G_UV, '贴图尺寸（cm）\n按世界坐标铺时，一张贴图覆盖的高度（纵向边长）', 50.0, 2000.0)
    aspect = scalar(m, 'TileAspect', 1.0, -4700, 750, G_UV, '贴图宽高比\n一张贴图在世界里的宽 ÷ 高；贴图被裁切拉伸过（seamfix 保留不到 90%）时用它补回单元的比例', 0.25, 4.0)
    uv_world = _custom(m, -4350, 500, 'WorldUV', AXIS_HLSL + 'return float2(dot(P, T) / Aspect, dot(P, B)) / Size;', CT.CMOT_FLOAT2,
                       [('P', wp, ''), ('Nrm', n_ws, ''), ('Size', size, ''), ('Aspect', aspect, '')])
    t_world = _custom(m, -4350, 650, 'WorldT', AXIS_HLSL + 'return T;', CT.CMOT_FLOAT3, [('Nrm', n_ws, '')])
    b_world = _custom(m, -4350, 780, 'WorldB', AXIS_HLSL + 'return B;', CT.CMOT_FLOAT3, [('Nrm', n_ws, '')])

    def by_world(on, off, y):
        return _switch(m, 'UseWorldUV', True, '按世界坐标铺\n开：一张贴图覆盖「贴图尺寸」厘米，不依赖网格 UV，任意大小的墙面砖都一样大；关：用网格 UV', on, off, -4050, y, G_UV)

    uv = by_world(uv_world, uv_mesh, 100)
    t_ws = by_world(t_world, t_mesh, 300)
    b_ws = by_world(b_world, b_mesh, 500)

    # ---- 覆盖层的开关和覆盖量（视差要用：长满的地方缝被填平，不再往下陷）----
    ov_desc = '覆盖层\n开：叠一层苔藓 / 积雪 / 灰尘，按结构层的高低长在缝里和低处，覆盖量可调；关：没有覆盖层（默认）'
    ov_amt = scalar(m, 'OverlayAmount', 0.35, -4050, 1700, G_OVL, '覆盖量\n0 为没有；越大长得越高、盖住的越多（和结构层高度比较，0.3 左右填满缝）', 0.0, 1.0)
    fill_on = node(m, unreal.MaterialExpressionMultiply, -3850, 1700, const_b=0.85)
    link(ov_amt, '', fill_on, 'A')
    fill = _switch(m, 'UseOverlay', False, ov_desc, fill_on, node(m, unreal.MaterialExpressionConstant, -3850, 1800, r=0.0), -3700, 1700, G_OVL)

    # ---- 视差 + 自阴影 ----
    h_obj = node(m, unreal.MaterialExpressionTextureObjectParameter, -4050, 1150, parameter_name='HeightTex', group=G_SURF, sampler_type=ST.SAMPLERTYPE_MASKS)
    h_obj.set_editor_property('texture', unreal.load_asset(f'{TEX_DIR}/{default}_H'))
    h_obj.set_editor_property('desc', '高度\n_H 贴图，白 = 高；视差和自阴影用')
    depth = scalar(m, 'ParallaxDepth', 0.03, -4050, 1350, G_POM, '视差深度\n整个高度范围的深度占一张贴图边长的比例；和烘焙法线用的深度一致', 0.0, 0.12)
    hard = scalar(m, 'ShadowHardness', 14.0, -4050, 1450, G_POM, '自阴影硬度\n越大影子边缘越硬', 2.0, 40.0)
    cam = node(m, unreal.MaterialExpressionCameraVectorWS, -4050, 850)
    sun = node(m, unreal.MaterialExpressionSkyAtmosphereLightDirection, -4050, 950)
    pom = _custom(m, -3650, 900, 'ParallaxOcclusion', POM_HLSL, CT.CMOT_FLOAT3,
                  [('UV', uv, ''), ('Vw', cam, ''), ('Lw', sun, ''), ('T', t_ws, ''), ('B', b_ws, ''), ('N', n_ws, ''),
                   ('Depth', depth, ''), ('Hardness', hard, ''), ('Tex', h_obj, ''), ('Fill', fill, '')])
    pom_uv = node(m, unreal.MaterialExpressionComponentMask, -3400, 850, r=True, g=True, b=False, a=False)
    link(pom, '', pom_uv, '')
    pom_lit = node(m, unreal.MaterialExpressionComponentMask, -3400, 1000, r=False, g=False, b=True, a=False)
    link(pom, '', pom_lit, '')
    one = node(m, unreal.MaterialExpressionConstant, -3400, 1100, r=1.0)

    def by_parallax(on, off, y):
        return _switch(m, 'UseParallax', True, '视差\n开：凹处陷下去、断面露出侧壁，并有自阴影；关：只靠法线（省性能）', on, off, -3200, y, G_POM)

    uv_final = by_parallax(pom_uv, uv, 600)
    lit = by_parallax(pom_lit, one, 1000)

    ddx = node(m, unreal.MaterialExpressionDDX, -3200, 250)
    link(uv, '', ddx, '')
    ddy = node(m, unreal.MaterialExpressionDDY, -3200, 350)
    link(uv, '', ddy, '')

    # ---- 贴图 ----
    bc = _sample(m, 'BaseColorTex', f'{TEX_DIR}/{default}_BC', ST.SAMPLERTYPE_COLOR, uv_final, ddx, ddy, -2800, -300, '基础色\n_BC 贴图（sRGB）')
    nm = _sample(m, 'NormalTex', f'{TEX_DIR}/{default}_N', ST.SAMPLERTYPE_NORMAL, uv_final, ddx, ddy, -2800, 100, '法线\n_N 贴图（DirectX）')
    orm = _sample(m, 'ORMTex', f'{TEX_DIR}/{default}_ORM', ST.SAMPLERTYPE_MASKS, uv_final, ddx, ddy, -2800, 500, 'ORM\nR = AO，G = 粗糙度，B = 金属度')

    # ---- 覆盖层：自己一套贴图，按遮罩和结构层混合（在乘 AO、自阴影之前，光照只算一次）----
    ov_scale = scalar(m, 'OverlayScale', 2.0, -3600, 1900, G_OVL, '覆盖层平铺倍数\n一张结构层贴图里铺几张覆盖层贴图', 0.25, 16.0)
    ov_uv = _mul(m, uv_final, ov_scale, -3400, 1900)
    ov_uv0 = _mul(m, uv, ov_scale, -3400, 2000)  # 求导用视差前的 UV，理由同 _sample
    ov_dx = node(m, unreal.MaterialExpressionDDX, -3250, 2000)
    link(ov_uv0, '', ov_dx, '')
    ov_dy = node(m, unreal.MaterialExpressionDDY, -3250, 2080)
    link(ov_uv0, '', ov_dy, '')
    ov_bc = _sample(m, 'OverlayBaseColorTex', f'{TEX_DIR}/{default}_BC', ST.SAMPLERTYPE_COLOR, ov_uv, ov_dx, ov_dy, -3000, 1900, '覆盖层基础色\n_BC 贴图（sRGB）', G_OVL)
    ov_nm = _sample(m, 'OverlayNormalTex', f'{TEX_DIR}/{default}_N', ST.SAMPLERTYPE_NORMAL, ov_uv, ov_dx, ov_dy, -3000, 2200, '覆盖层法线\n_N 贴图（DirectX）', G_OVL)
    ov_orm = _sample(m, 'OverlayORMTex', f'{TEX_DIR}/{default}_ORM', ST.SAMPLERTYPE_MASKS, ov_uv, ov_dx, ov_dy, -3000, 2500, '覆盖层 ORM', G_OVL)
    ov_h = _sample(m, 'OverlayHeightTex', f'{TEX_DIR}/{default}_H', ST.SAMPLERTYPE_MASKS, ov_uv, ov_dx, ov_dy, -3000, 2800, '覆盖层高度\n_H 贴图，白 = 高；决定边缘的毛刺', G_OVL)
    ov_thick = scalar(m, 'OverlayThickness', 0.3, -3600, 2300, G_OVL, '覆盖层起伏\n覆盖层自身高度对边缘的影响，越大边缘越毛', 0.0, 1.0)
    ov_sharp = scalar(m, 'OverlaySharpness', 12.0, -3600, 2400, G_OVL, '边缘硬度\n越大覆盖层边缘越利落', 1.0, 60.0)
    ov_noise_amt = scalar(m, 'OverlayNoiseStrength', 0.25, -3600, 2500, G_OVL, '成片变化\n大尺度噪声让有的地方多长、有的地方少长', 0.0, 1.0)
    ov_noise_size = scalar(m, 'OverlayNoiseSize', 2.7, -3600, 2600, G_OVL, '成片变化尺度（结构层贴图张数）\n不要填整数', 0.5, 12.0)
    ov_up = scalar(m, 'OverlayUpFacing', 0.0, -3600, 2700, G_OVL, '朝上多长\n朝上的面多长多少（屋顶、地面）；竖直的墙不受影响', 0.0, 1.0)
    ov_nd = node(m, unreal.MaterialExpressionDivide, -3400, 2600)
    link(uv, '', ov_nd, 'A')
    link(ov_noise_size, '', ov_nd, 'B')
    ov_noise = node(m, unreal.MaterialExpressionTextureSample, -3250, 2600, texture=unreal.load_asset(MACRO_NOISE), sampler_type=ST.SAMPLERTYPE_MASKS)
    link(ov_nd, '', ov_noise, 'UVs')
    ov_mask = _custom(m, -2700, 2400, 'OverlayMask', OVERLAY_HLSL, CT.CMOT_FLOAT1,
                      [('Tex', h_obj, ''), ('UV', uv_final, ''), ('DX', ddx, ''), ('DY', ddy, ''), ('OvH', ov_h, 'R'),
                       ('Amount', ov_amt, ''), ('Thickness', ov_thick, ''), ('Sharpness', ov_sharp, ''),
                       ('Noise', ov_noise, 'G'), ('NoiseStrength', ov_noise_amt, ''), ('Nrm', n_ws, ''), ('UpFacing', ov_up, '')])

    def ov_mix(base, base_out, over, over_out, y):
        e = node(m, unreal.MaterialExpressionLinearInterpolate, -2550, y)
        link(base, base_out, e, 'A')
        link(over, over_out, e, 'B')
        link(ov_mask, '', e, 'Alpha')
        return _switch(m, 'UseOverlay', False, ov_desc, e, base, -2400, y, G_OVL, off_out=base_out)

    ov_tint = vector(m, 'OverlayTint', unreal.LinearColor(1, 1, 1, 1), -3000, 1750, G_OVL, '覆盖层调色\n乘在覆盖层基础色上；同一张苔藓 / 雪贴图放到不同材质上时在这里调冷暖深浅，不用重新烘焙')
    ov_bc_t = _mul(m, ov_bc, ov_tint, -2750, 1850, 'RGB')
    bc_s = ov_mix(bc, 'RGB', ov_bc_t, '', -300)
    nm_s = ov_mix(nm, 'RGB', ov_nm, 'RGB', 100)
    orm_s = ov_mix(orm, 'RGB', ov_orm, 'RGB', 500)
    orm_ao = node(m, unreal.MaterialExpressionComponentMask, -2350, -100, r=True, g=False, b=False, a=False)
    link(orm_s, '', orm_ao, '')
    orm_rough = node(m, unreal.MaterialExpressionComponentMask, -2350, 850, r=False, g=True, b=False, a=False)
    link(orm_s, '', orm_rough, '')

    # 底色：× Tint × AO × 自阴影
    tint = vector(m, 'Tint', unreal.LinearColor(1, 1, 1, 1), -2500, -450, G_SURF, '调色\n乘在基础色上')
    col = _mul(m, bc_s, tint, -2300, -300)
    ao_amt = scalar(m, 'AOStrength', 0.8, -2500, -100, G_SURF, '缝隙压暗\nAO 压进底色的比例，0 为不压', 0.0, 1.0)
    col = _mul(m, col, _one_minus_lerp(m, orm_ao, ao_amt, -2300, -100), -2100, -300)
    sh_amt = scalar(m, 'ShadowStrength', 0.6, -2500, 50, G_POM, '自阴影深浅\n高处在低处投的太阳影子有多深，0 为不投', 0.0, 1.0)
    sh_tint = vector(m, 'ShadowTint', unreal.LinearColor(0.42, 0.45, 0.62, 1), -2500, 150, G_POM, '自阴影颜色\n影子里底色乘的颜色（偏蓝紫，和场景的影子一致）')
    occ = node(m, unreal.MaterialExpressionOneMinus, -2450, 280)
    link(lit, '', occ, '')
    occ_w = _mul(m, occ, sh_amt, -2300, 280)
    sh_col = node(m, unreal.MaterialExpressionLinearInterpolate, -2100, 200)
    link(node(m, unreal.MaterialExpressionConstant3Vector, -2300, 400, constant=unreal.LinearColor(1, 1, 1, 0)), '', sh_col, 'A')
    link(sh_tint, '', sh_col, 'B')
    link(occ_w, '', sh_col, 'Alpha')
    base = _mul(m, col, sh_col, -1900, -300)

    # 大尺度变化：两层不同尺度的低频噪声（比一张贴图大、且不是整数倍），让大墙面上一片深一片浅，
    # 打散「同一张贴图重复」的格子感。用视差前的 UV，变化贴在墙上不随视角滑动
    macro_tex = unreal.load_asset(MACRO_NOISE)
    macro_amt = scalar(m, 'MacroVariation', 0.5, -2500, -1100, G_MACRO, '大尺度变化\n大片深浅变化的强度，0 为没有；墙面大、看得出重复时调大', 0.0, 1.0)
    macro_size = scalar(m, 'MacroSize', 3.7, -3200, -1000, G_MACRO, '变化尺度（贴图张数）\n一片深浅变化跨几张贴图；不要填整数，否则和贴图一起重复', 1.5, 12.0)
    macro_tint = vector(m, 'MacroTint', unreal.LinearColor(0.72, 0.68, 0.70, 1), -2500, -1000, G_MACRO, '变化颜色\n深的那片底色乘的颜色')

    def macro_layer(scale, y):
        d = node(m, unreal.MaterialExpressionDivide, -3000, y, const_b=scale)
        link(macro_size, '', d, 'B') if scale == 1.0 else None
        if scale != 1.0:
            k = node(m, unreal.MaterialExpressionMultiply, -3100, y + 80, const_b=scale)
            link(macro_size, '', k, 'A')
            link(k, '', d, 'B')
        link(uv, '', d, 'A')
        t = node(m, unreal.MaterialExpressionTextureSample, -2850, y, texture=macro_tex, sampler_type=ST.SAMPLERTYPE_MASKS)
        link(d, '', t, 'UVs')
        return t

    n1, n2 = macro_layer(1.0, -900), macro_layer(3.7, -700)
    # 贴图 G 通道是成团的块状场（平均约 0.63）；两层相乘平均约 0.4，拉开对比得到成片的斑块
    both = _mul(m, n1, n2, -2650, -800, 'G', 'G')
    gain = node(m, unreal.MaterialExpressionMultiply, -2500, -800, const_b=2.5)
    link(both, '', gain, 'A')
    bias = node(m, unreal.MaterialExpressionSubtract, -2380, -800, const_b=0.6)
    link(gain, '', bias, 'A')
    patch = node(m, unreal.MaterialExpressionSaturate, -2120, -800)
    link(_mul(m, bias, macro_amt, -2250, -800), '', patch, '')
    macro_col = node(m, unreal.MaterialExpressionLinearInterpolate, -1950, -800)
    link(node(m, unreal.MaterialExpressionConstant3Vector, -2120, -950, constant=unreal.LinearColor(1, 1, 1, 0)), '', macro_col, 'A')
    link(macro_tint, '', macro_col, 'B')
    link(patch, '', macro_col, 'Alpha')
    base = _mul(m, base, macro_col, -1750, -500)

    # 法线：切线空间 → 世界空间
    ns = scalar(m, 'NormalStrength', 1.0, -2500, 650, G_SURF, '法线强度\n1 为原样；凹凸看着太平时调大', 0.0, 3.0)
    nrm = _custom(m, -2100, 600, 'NormalToWorld', 'float3 n = float3(TN.xy * Strength, TN.z);\nreturn normalize(n.x * T + n.y * B + n.z * N);', CT.CMOT_FLOAT3,
                  [('TN', nm_s, ''), ('T', t_ws, ''), ('B', b_ws, ''), ('N', n_ws, ''), ('Strength', ns, '')])

    rscale = scalar(m, 'RoughnessScale', 1.0, -2500, 900, G_SURF, '粗糙度倍率\n乘在 ORM 的粗糙度上', 0.2, 1.5)
    rough = _mul(m, orm_rough, rscale, -2100, 850)

    graded = S.grade(m, base, -1500, -300, G_SURF)
    t = S.toon_slab(m, graded, -1000, 0, G_SURF, rough=0.85, spec=0.1, profile=surface_profile())
    link(rough, '', t, 'Roughness')  # 用贴图粗糙度替换 toon_slab 默认接的常量
    link(nrm, '', t, 'Normal')
    if displaced:
        # 置换：结构层高度，长满覆盖层的地方按覆盖层填平（和视差里的 Fill 一致）；只往外推（Center = 0）
        m.set_editor_property('enable_tessellation', True)
        m.set_editor_property('displacement_scaling', unreal.DisplacementScaling(magnitude=DISPLACE_MAX, center=0.0))
        d_depth = scalar(m, 'DisplacementDepth', 5.0, -1500, 1300, G_POM, '置换深度（cm）\n表面最高处往外推多少；只在置换版母材质里有效，最大 ' + str(int(DISPLACE_MAX)), 0.0, DISPLACE_MAX)
        disp = _custom(m, -1200, 1200, 'Displace', 'float h = max(Tex.SampleLevel(TexSampler, UV, 0).r, Fill);\nreturn h * Depth / MaxD;', CT.CMOT_FLOAT1,
                       [('Tex', h_obj, ''), ('UV', uv, ''), ('Fill', fill, ''), ('Depth', d_depth, ''),
                        ('MaxD', node(m, unreal.MaterialExpressionConstant, -1400, 1400, r=DISPLACE_MAX), '')])
        S.MEL.connect_material_property(disp, '', unreal.MaterialProperty.MP_DISPLACEMENT)
    return S.finish(m)
