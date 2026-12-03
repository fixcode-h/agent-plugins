# -*- coding: utf-8 -*-
"""风格化材质预览：导入贴图并建材质（ue_build_materials.py），在预览关卡里摆圆柱 + 方墙，截三张图后退出编辑器。

用独立的编辑器进程跑（带窗口，Zen 已运行）。要用 -ExecCmds="py ..."：-ExecutePythonScript 跑完脚本立刻退出，等不到截图。
  UnrealEditor.exe <工程名>.uproject -ExecCmds="py <本文件的绝对路径>"
环境变量 STYLIZED_PREVIEW 指定预览哪个实例（materials.json 的 instances 名），默认第一个。
截图在 Saved/Screenshots/WindowsEditor/：StylizedPreview_<名>_Cylinder（正对圆柱，和参考图材质球同机位）、_Overview（圆柱 + 墙）、_Grazing（贴着墙面斜看的近景，看砖面和缝里的细节）。
材料目录、内容目录等配置同 ue_build_materials.py（环境变量 MATERIAL_KIT / MATERIAL_CONTENT）；
预览关卡放哪由 MATERIAL_PREVIEW_MAP 指定，默认 /Game/Maps/StylizedMaterials/L_StylizedPreview。
灯光：工程里有场景风格（TkSceneStyleActor + DA_SceneStyle_Stylized）就用它，并先跑同目录的 tune_scene_style_stylized.py；
没有就只摆太阳、天空、天光、雾，用引擎默认值。地面材质 M_SnowGround 不存在时用引擎的基础材质。
"""
import math
import os
import sys
from pathlib import Path

import unreal

sys.path.insert(0, str(Path(__file__).resolve().parent))
import importlib  # noqa: E402

import ue_build_materials as B  # noqa: E402

importlib.reload(B)

MAP = os.environ.get('MATERIAL_PREVIEW_MAP') or '/Game/Maps/StylizedMaterials/L_StylizedPreview'
MAP_DIR = MAP.rsplit('/', 1)[0]
LEVELS = unreal.get_editor_subsystem(unreal.LevelEditorSubsystem)
ACTORS = unreal.get_editor_subsystem(unreal.EditorActorSubsystem)
MEL = unreal.MaterialEditingLibrary
CYL_RADIUS, CYL_HEIGHT = 80.0, 200.0   # 圆柱：直径 160、高 200（参考图材质球的比例）
WALL = 300.0                          # 墙高
CYL_YAW = 63.0                        # 圆柱绕竖轴转多少度，让剥落的洞正对相机
STYLE = '/Game/Rendering/SceneStyles/DA_SceneStyle_Stylized'
GROUND = '/Game/Rendering/Materials/M_SnowGround'
HAS_STYLE = hasattr(unreal, 'TkSceneStyleActor') and unreal.EditorAssetLibrary.does_asset_exist('/Game/Rendering/SceneStyles/DA_SceneStyle_Playground')
PROJECT = Path(unreal.Paths.convert_relative_path_to_full(unreal.Paths.project_dir()))


def spawn(cls, label, xyz, rot=(0, 0, 0), scale=None):
    a = ACTORS.spawn_actor_from_class(cls, unreal.Vector(*xyz), unreal.Rotator(roll=rot[0], pitch=rot[1], yaw=rot[2]))
    a.set_actor_label(label)
    if scale:
        a.set_actor_scale3d(unreal.Vector(*scale))
    return a


def nanite_shape(shape):
    """预览用的 Nanite 版基础形状：从引擎的 BasicShapes 复制一份到预览目录并打开 Nanite（置换版母材质要 Nanite 网格才会细分）。
    引擎自带的不改"""
    path = f'{MAP_DIR}/SM_Preview{shape}'
    if not unreal.EditorAssetLibrary.does_asset_exist(path):
        unreal.EditorAssetLibrary.duplicate_asset(f'/Engine/BasicShapes/{shape}', path)
    sm = unreal.load_asset(path)
    sms = unreal.get_editor_subsystem(unreal.StaticMeshEditorSubsystem)
    ns = sms.get_nanite_settings(sm)
    if not ns.get_editor_property('enabled'):
        ns.set_editor_property('enabled', True)
        sms.set_nanite_settings(sm, ns, True)
        unreal.EditorAssetLibrary.save_loaded_asset(sm)
    return sm


def mesh(label, shape, xyz, scale, mat, yaw=0, nanite=True):
    a = spawn(unreal.StaticMeshActor, label, xyz, (0, 0, yaw), scale)
    # 地面等不需要置换的用引擎原版（非 Nanite）：放到 Nanite 网格上，引擎会给材质打「用于 Nanite」标记，
    # 存盘时把共享的地面材质也改写了（M_SnowGround 实测）
    a.static_mesh_component.set_static_mesh(nanite_shape(shape) if nanite else unreal.load_asset(f'/Engine/BasicShapes/{shape}'))
    a.static_mesh_component.set_material(0, mat)
    return a


def child(parent, name, scalars, world_uv):
    """预览用的子实例。圆柱用网格 UV（和参考图的材质球一样绕一圈），墙直接用按世界坐标铺的原实例"""
    full = f'{MAP_DIR}/{name}'
    mi = unreal.load_asset(full) if unreal.EditorAssetLibrary.does_asset_exist(full) else unreal.AssetToolsHelpers.get_asset_tools().create_asset(
        name, MAP_DIR, unreal.MaterialInstanceConstant, unreal.MaterialInstanceConstantFactoryNew())
    MEL.set_material_instance_parent(mi, parent)
    MEL.set_material_instance_static_switch_parameter_value(mi, 'UseWorldUV', world_uv)
    for k, v in scalars.items():
        MEL.set_material_instance_scalar_parameter_value(mi, k, v)
    MEL.update_material_instance(mi)
    unreal.EditorAssetLibrary.save_loaded_asset(mi)
    return mi


def build_level(mi, name, tile):
    if unreal.EditorAssetLibrary.does_asset_exist(MAP):
        LEVELS.load_level(MAP)
        for a in ACTORS.get_all_level_actors():
            ACTORS.destroy_actor(a)
    else:
        LEVELS.new_level(MAP, False)
    aspect = MEL.get_material_instance_scalar_parameter_value(mi, 'TileAspect') or 1.0  # 贴图宽高比，圆柱绕一圈时横向按它补
    cyl = child(mi, f'MI_Preview_{name}_Cylinder', {'Tiling': CYL_HEIGHT / tile, 'TilingU': 2 * math.pi * CYL_RADIUS / CYL_HEIGHT / aspect}, False)
    ground = unreal.load_asset(GROUND) if unreal.EditorAssetLibrary.does_asset_exist(GROUND) else unreal.load_asset('/Engine/BasicShapes/BasicShapeMaterial')
    mesh('Ground', 'Cube', (0, 0, -5), (40, 40, 0.1), ground, nanite=False)
    mesh('PreviewCylinder', 'Cylinder', (0, 0, CYL_HEIGHT / 2), (CYL_RADIUS / 50, CYL_RADIUS / 50, CYL_HEIGHT / 100), cyl, yaw=CYL_YAW)
    # 墙：600 × 300 的大墙面，直接用按世界坐标铺的实例（贴图平铺两次，顺便看接缝和重复感）
    # 墙用单面平板（法线朝总览相机）：方块的棱是硬边，置换版母材质会沿各面法线把棱撕开（盖瓦实测成了一地碎片）
    wall = mesh('PreviewWall', 'Plane', (250, 520, WALL / 2), (WALL / 50, WALL / 100, 1), mi)
    yaw = math.radians(-25)
    wall_n = unreal.Vector(-math.sin(-yaw), -math.cos(yaw), 0)       # 原来方块墙朝外的方向
    wall_x = unreal.Vector(math.cos(yaw), math.sin(yaw), 0)
    wall.set_actor_rotation(unreal.MathLibrary.make_rot_from_zx(wall_n, wall_x), False)
    # 灯光、天空、雾、后期全部由场景风格预设决定（DA_SceneStyle_Stylized，数值在 tune_scene_style_stylized.py）
    sun = spawn(unreal.DirectionalLight, 'Sun', (0, 0, 800))
    sun.light_component.set_editor_property('atmosphere_sun_light', True)
    spawn(unreal.SkyAtmosphere, 'Sky', (0, 0, 0))
    sky = spawn(unreal.SkyLight, 'SkyLight', (0, 0, 500))
    sky.light_component.set_editor_property('real_time_capture', True)
    spawn(unreal.ExponentialHeightFog, 'Fog', (0, 0, 0))
    if HAS_STYLE:
        style = spawn(unreal.TkSceneStyleActor, 'SceneStyle', (0, 0, 300))
        style.set_preset(unreal.load_asset(STYLE))
        style.apply()
    else:
        sun.set_actor_rotation(unreal.Rotator(roll=0, pitch=-40, yaw=35), False)  # 和参考图一样从左前上方来光
    close = spawn(unreal.CameraActor, 'CameraCylinder', (-560, 0, CYL_HEIGHT / 2 + 10), (0, -1, 0))
    close.camera_component.set_field_of_view(38)
    wide = spawn(unreal.CameraActor, 'CameraOverview', (-700, 150, 190), (0, -5, 22))
    wide.camera_component.set_field_of_view(60)
    # 贴墙近景：站在墙面前 60 厘米、偏到墙的一侧，斜着看过去（掠射角下砖的凸起、倒角、缝里的砂粒最明显）
    t = wall.get_actor_transform()
    along, out = t.transform_direction(unreal.Vector(1, 0, 0)), t.transform_direction(unreal.Vector(0, 0, 1))
    face = wall.get_actor_location() + out * 2.0
    eye = face + out * 60.0 - along * 140.0 + unreal.Vector(0, 0, 20)
    look = face + along * 60.0 - unreal.Vector(0, 0, 15)
    graze = spawn(unreal.CameraActor, 'CameraGrazing', (eye.x, eye.y, eye.z))
    graze.set_actor_rotation(unreal.MathLibrary.find_look_at_rotation(eye, look), False)
    graze.camera_component.set_field_of_view(50)
    LEVELS.save_current_level()
    return close, wide, graze


def main():
    name = os.environ.get('STYLIZED_PREVIEW')
    mats = B.build([name] if name else None)
    if HAS_STYLE:
        exec(open(Path(__file__).resolve().parent / 'tune_scene_style_stylized.py', encoding='utf-8').read(), {})
    name = name or next(iter(mats))
    tile = MEL.get_material_instance_scalar_parameter_value(mats[name], 'TileSize')  # 圆柱上的砖和墙上一样大
    close, wide, graze = build_level(mats[name], name, tile)
    unreal.EditorLoadingAndSavingUtils.save_dirty_packages(True, True)
    ues = unreal.get_editor_subsystem(unreal.UnrealEditorSubsystem)
    # 按时间等，不按帧数：天光实时捕获、Lumen、材质编译都要十几秒以上才稳定，机器快时 400 帧只有十几秒
    # 一张一张截：每张先切机位、等 6 秒让画面稳定再截，确认文件写出来了再切下一张。
    # 不用固定时刻：大贴图加载时一帧可能卡几十秒，按时刻会在同一帧里连发几张，只存下最后一张。
    # 编辑器窗口在后台时视口不重画，截图请求会一直挂着：开实时并每帧刷新视口，20 秒没出文件就重截。
    les = unreal.get_editor_subsystem(unreal.LevelEditorSubsystem)
    # 不调 editor_set_viewport_realtime(True)：引擎里它只是「移除实时覆盖」，从没加过时会弹 ensure，也不会打开实时（见 LevelEditorSubsystem.cpp）
    # 窗口在后台时编辑器默认降到约 3 帧且视口不重画，截图请求会一直挂着：截图期间关掉后台降频，退出前恢复
    # （这个设置类没有暴露给 Python，按路径取默认对象；取不到时只警告，窗口在前台照样能截）
    perf = unreal.find_object(None, '/Script/UnrealEd.Default__EditorPerformanceSettings')
    throttle = None
    try:
        throttle = perf.get_editor_property('bThrottleCPUWhenNotForeground')
        perf.set_editor_property('bThrottleCPUWhenNotForeground', False)
    except Exception as e:
        unreal.log_warning(f'[StylizedPreview] 关不掉后台降频（{e}），编辑器窗口要留在前台')
    out_dir = Path(unreal.Paths.convert_relative_path_to_full(unreal.Paths.project_saved_dir())) / 'Screenshots' / 'WindowsEditor'
    shots = [(close, 'Cylinder'), (wide, 'Overview'), (graze, 'Grazing')]
    state = {'t': 0.0, 'i': 0, 'next': 24.0, 'step': 'view', 'since': 0.0}

    def tick(dt):
        state['t'] += min(dt, 1.0)  # 卡顿的长帧只算 1 秒
        les.editor_invalidate_viewports()
        if state['t'] < state['next']:
            return
        if state['i'] < len(shots):
            cam, tag = shots[state['i']]
            png = out_dir / f'StylizedPreview_{name}_{tag}.png'
            if state['step'] == 'view':
                ues.set_level_viewport_camera_info(cam.get_actor_location(), cam.get_actor_rotation())
                state.update(step='shoot', next=state['t'] + 6.0)
            elif state['step'] == 'shoot':
                if png.exists():
                    png.unlink()
                unreal.AutomationLibrary.take_high_res_screenshot(1600, 900, png.name, cam)
                state.update(step='wait', since=state['t'])
            elif png.exists():
                state.update(i=state['i'] + 1, step='view', next=state['t'] + 2.0)
            elif state['t'] - state['since'] > 20.0:
                unreal.log_warning(f'[StylizedPreview] {tag} 截图 20 秒没写出来，重截')
                state['step'] = 'shoot'
            return
        unreal.unregister_slate_post_tick_callback(handle)
        # 存盘前复查贴图设置：等截图的几十秒里，法线识别通知上的「恢复」若被点过，这里改回再存
        n = B.check_textures()
        if n:
            unreal.log_warning(f'[StylizedPreview] 改正了 {n} 张贴图的设置')
        if throttle is not None:
            perf.set_editor_property('bThrottleCPUWhenNotForeground', throttle)
        unreal.EditorLoadingAndSavingUtils.save_dirty_packages(True, True)
        unreal.log('[StylizedPreview] done')
        unreal.SystemLibrary.quit_editor()

    handle = unreal.register_slate_post_tick_callback(tick)


main()
