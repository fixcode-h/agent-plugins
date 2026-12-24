# UE 怎么做（用户指定 UE 时才读）

**先看能不能用。** 这里的脚本是从一个示例工程里带出来的，母材质 `M_EnvSurface` 依赖那个工程的几样东西（见下「工程里要先有的东西」）。动手前先查这个项目有没有：

- 都有，或用户同意补上：照下面用脚本。
- 没有：贴图照常出、照常烘焙（`build_maps.py`、`mattool.py` 不挑工程），材质用引擎自带的节点按 [techniques.md](techniques.md) 的「UE」列在项目自己的母材质上做，不硬套 `M_EnvSurface`。

**脚本自己会存盘。** `ue_build_materials.py`、`ue_preview.py`、`tune_scene_style_stylized.py` 会新建、改写并保存贴图、材质、材质实例、预览关卡和场景风格，`ue_preview.py` 退出前还会把它那个编辑器里所有没保存的包一起存掉。跑之前告诉用户会写哪些目录，得到同意再跑；目录先用下面的环境变量指到项目里合适的地方；母材质固定写到 `/Game/Rendering/Materials`（`build_env_surface.py` 的 `PATH`），要换地方就把脚本拷进项目再改。

下面表格和默认值里的路径都是示例工程的，换成你的项目里的。

## 脚本（`tools/ue/`）

| 脚本 | 做什么 | 在哪跑 |
| --- | --- | --- |
| `build_maps.py` | 单层材质：从生图的基础色 + 高度图烘出 `_BC / _H / _N / _ORM`（另有填砂浆、块面朝向、颜色校正） | 命令行 |
| `build_composite.py` | 多层材质：按遮罩把几层材料合成一张统一高度图再烘焙（灰泥剥落露砖这类） | 命令行 |
| `materials.example.json` | 上面两个脚本和 UE 实例的配置示例（示例工程的红砖、灰泥砖） | — |
| `build_env_surface.py` | 母材质 `M_EnvSurface`：世界坐标铺贴图、视差遮蔽 + 自阴影、大尺度变化、Toon 明暗 | 编辑器（被下面的脚本 import） |
| `style_lib.py` | 建材质节点的小工具和统一调色 / Toon 明暗（`build_env_surface.py` 依赖它） | 编辑器 |
| `ue_build_materials.py` | 导入贴图、重建母材质、按配置建材质实例；实例配置里有 `toon_profile` 时另建该实例自己的 Toon Profile（`TP_<名>`，Substrate NPR 明暗，曲线怎么定见 techniques.md） | 编辑器 |
| `ue_preview.py` | 导入 + 建实例 + 摆圆柱和墙的预览关卡 + 截三张图后退出 | 独立编辑器进程 |
| `tune_scene_style_stylized.py` | 预览场景的灯光、天光、曝光、后期。只对有 `DA_SceneStyle_*` 场景风格资产的示例工程有用 | 编辑器（`ue_preview.py` 自动调用） |

## 配置（环境变量）

| 变量 | 作用 | 默认（示例工程的路径） |
| --- | --- | --- |
| `MATERIAL_KIT` | 材料目录：下面有 `Textures/{BaseColor,Height,Final}` 和 `materials.json`（或 `Scripts/materials.json`） | `SourceArt/Environment/StylizedMaterials` |
| `MATERIAL_CONTENT` | 贴图和材质实例放在哪个内容目录 | `/Game/Environment/StylizedMaterials` |
| `MATERIAL_DEFAULT` | 母材质的默认贴图组 | 配置里第一个实例的 `maps` |
| `MATERIAL_PREVIEW_MAP` | 预览关卡 | `/Game/Maps/StylizedMaterials/L_StylizedPreview` |
| `STYLIZED_PREVIEW` | 预览哪个实例 | 配置里第一个 |

## 跑起来

```powershell
$ue = "<技能目录>/tools/ue"
python "$ue/build_maps.py" RedBrick                    # 烘焙单层材质（在工程根目录跑）
python "$ue/build_composite.py" PlasterBrick           # 烘焙多层材质
$env:STYLIZED_PREVIEW = "RedBrick"                      # 预览：起一个独立编辑器，截图后自动退出
& "<UE>/Engine/Binaries/Win64/UnrealEditor.exe" <工程名>.uproject -ExecCmds="py <tools/ue/ue_preview.py 的绝对路径>"
```

截图在 `Saved/Screenshots/WindowsEditor/StylizedPreview_<名>_{Cylinder,Overview,Grazing}.png`（Grazing 是贴着墙斜看的近景，查砖面和缝的细节）。用 `-ExecCmds` 而不是 `-ExecutePythonScript`（后者跑完脚本立即退出，等不到截图）；项目的编辑器要先起 ZenServer 之类的，按项目自己的启动办法来。一次约 2 分钟，超过 10 分钟就是卡住了：按命令行找到自己起的编辑器进程结束掉，再查日志。

- 导入新贴图时会弹「纹理 xx_N 已被导入为法线贴图」：设置是对的，**不要点「恢复」**（会把法线贴图改坏）。导入脚本按后缀把贴图设置全部显式设好并核对，不依赖这个自动识别。
- 换网格、换材质之前想清楚会不会连带改到共享资产（比如地面换成 Nanite 网格，引擎会给地面材质加标记并被存下来）。

## 工程里要先有的东西

`build_env_surface.py` 开头也写了：

- 渲染设置开 Substrate（Toon BSDF 是 Substrate 节点）
- `style_lib.py` 用到的调色函数 `MF_StyleGrade` 和全局参数 `MPC_Style`：统一调色用。没有就自己建一个同名的，或把这几个脚本拷进项目、在拷出来的 `style_lib.py` 里去掉这一步
- 一张可平铺的块状噪声贴图（`build_env_surface.py` 的 `MACRO_NOISE`）
- 场景风格（`TkSceneStyleActor` 和 `DA_SceneStyle_Playground`）可选：没有时 `ue_preview.py` 只摆太阳、天空、天光、雾，用引擎默认值；地面材质找不到时用引擎的基础材质

## 约束

不手改 `Content/` 下的二进制资产；母材质只在脚本里定义；数值都做成实例参数或配置；贴图和 `.uasset` 按项目自己的版本管理规矩提交。

两个软件共用的部分（参考图、生图原图、烘焙结果、`materials.json`、`build_maps.py`、`build_composite.py`）放在材料目录里；Blender 直接读 `Textures/Final` 下烘好的贴图。
