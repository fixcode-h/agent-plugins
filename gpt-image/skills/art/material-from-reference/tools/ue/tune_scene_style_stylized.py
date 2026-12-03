import unreal

# 风格化材质场景的场景风格（DA_SceneStyle_Stylized）：照参考图（材质球展示图）的光——柔和的暖色主光从左前上方来，
# 天光明亮偏蓝、影子是亮的冷灰而不是黑，固定曝光，略提饱和与对比。材质预览关卡和之后用这些材质搭的场景都用它。
# 在编辑器 Python 里运行，可用 V={...} 覆盖个别数值；SAVE=False 时只改内存。没有预设时复制测试场的预设再改。
# 注意事项同 tune_scene_style_playground.py：曝光固定、天空亮度用「大气 → 天空亮度」提、影子颜色来自天光。
PATH = "/Game/Rendering/SceneStyles/DA_SceneStyle_Stylized"
EAL = unreal.EditorAssetLibrary
if not EAL.does_asset_exist(PATH):
    EAL.duplicate_asset("/Game/Rendering/SceneStyles/DA_SceneStyle_Playground", PATH)
P = unreal.load_asset(PATH)
C = unreal.LinearColor
V = globals().get("V", {})
SAVE = globals().get("SAVE", True)


def v(key, default):
    return V.get(key, default)


sun = P.get_editor_property("sun")
sun.set_editor_property("rotation", unreal.Rotator(roll=0, pitch=v("sun_pitch", -40.0), yaw=v("sun_yaw", 35.0)))
sun.set_editor_property("intensity", v("sun_lux", 9.0))
sun.set_editor_property("color", C(*v("sun_color", (1.0, 0.95, 0.87, 1))))
sun.set_editor_property("source_angle", v("sun_soft", 4.0))
sun.set_editor_property("contact_shadow_length", v("contact", 0.03))
P.set_editor_property("sun", sun)

sky = P.get_editor_property("sky")
sky.set_editor_property("intensity", v("sky", 1.0))
sky.set_editor_property("color", C(*v("sky_color", (0.82, 0.88, 1.0, 1))))
sky.set_editor_property("lower_hemisphere_color", C(*v("lower", (0.55, 0.52, 0.5, 1))))
P.set_editor_property("sky", sky)

atm = P.get_editor_property("atmosphere")
atm.set_editor_property("apply", True)
atm.set_editor_property("sky_luminance_factor", C(*v("sky_lum", (2.2, 2.4, 2.7, 1))))
atm.set_editor_property("height_fog_contribution", v("fog_on_sky", 0.3))
P.set_editor_property("atmosphere", atm)

fog = P.get_editor_property("fog")
fog.set_editor_property("density", v("fog", 0.006))
fog.set_editor_property("height_falloff", v("fog_falloff", 0.15))
fog.set_editor_property("color", C(*v("fog_color", (1.4, 1.6, 2.0, 1))))
fog.set_editor_property("start_distance", v("fog_start", 3000.0))
P.set_editor_property("fog", fog)

sp = P.get_editor_property("style_parameters")
sp.set_editor_property("collection", unreal.load_asset("/Game/Rendering/Style/MPC_Style"))
sp.set_editor_property("scalars", v("mpc_scalars", {"Saturation": 1.0, "SheenScale": 1.0, "OutlineWidthScale": 1.0}))
sp.set_editor_property("colors", {k: C(*c) for k, c in v("mpc_colors", {"Tint": (1, 1, 1, 1), "OutlineTint": (1, 1, 1, 1)}).items()})
P.set_editor_property("style_parameters", sp)

pp = P.get_editor_property("post_process")


def po(name, value):
    pp.set_editor_property("override_" + name, True)
    pp.set_editor_property(name, value)


po("auto_exposure_method", unreal.AutoExposureMethod.AEM_MANUAL)
po("auto_exposure_apply_physical_camera_exposure", False)
po("auto_exposure_bias", v("ev", -1.9))
po("color_saturation", unreal.Vector4(1, 1, 1, v("sat", 1.0)))
po("color_contrast", unreal.Vector4(1, 1, 1, v("con", 1.06)))
po("color_gain_highlights", unreal.Vector4(*v("hi_gain", (1.0, 0.99, 0.97, 1.0))))
po("color_gain_shadows", unreal.Vector4(*v("sh_gain", (0.98, 0.98, 1.03, 1.0))))
po("color_saturation_shadows", unreal.Vector4(1, 1, 1, v("sh_sat", 1.0)))
po("color_offset_shadows", unreal.Vector4(*v("lift", (0.01, 0.01, 0.015, 0.0))))
po("color_gamma_shadows", unreal.Vector4(1.0, 1.0, 1.0, v("shadow_gamma", 1.0)))
po("white_temp", v("temp", 6500.0))
po("bloom_intensity", v("bloom", 0.15))
po("bloom_threshold", v("bloom_th", 1.5))
po("vignette_intensity", v("vig", 0.1))
po("film_toe", 0.6)
po("film_shoulder", 0.28)
P.set_editor_property("post_process", pp)
if SAVE:
    EAL.save_loaded_asset(P)

for world in (unreal.get_editor_subsystem(unreal.UnrealEditorSubsystem).get_editor_world(), unreal.get_editor_subsystem(unreal.UnrealEditorSubsystem).get_game_world()):
    if world:
        for a in unreal.GameplayStatics.get_all_actors_of_class(world, unreal.TkSceneStyleActor):
            if a.get_editor_property("preset") == P:
                a.apply()
"applied"
