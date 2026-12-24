# 什么效果用什么技术

先在参考图里认出效果，再查这张表选实现方式。两个软件各一列：按目标软件看对应的那一列（用户没指定时是 Blender）。

- 「Blender」列里标了「脚本」的是 `tools/blender_material.py` 已经搭好、改命令行参数就行的；其余要在工程里加节点。
- 「UE」列里标了「示例工程」的是 `M_EnvSurface` 已经做好、直接调实例参数的（要先按 [ue.md](ue.md) 看这个工程能不能用它）；其余是引擎里有的办法，没用脚本试过，用之前先在预览场景里验证。

## 表面形状

| 效果 | 认法 | UE | Blender |
| --- | --- | --- | --- |
| 小起伏、面的朝向 | 表面有明暗变化，但轮廓是平的 | 法线贴图（示例工程：`NormalTex` + `NormalStrength`） | Normal Map 节点接 Principled BSDF 的 Normal（脚本：`--relief normal`）；或高度图接 Bump 节点 |
| 有深度的缝、砖凸出墙面 | 斜着看时砖挡住了后面的缝；缝里有砖投下的影子 | 视差遮蔽 + 朝光方向的自阴影（示例工程：`UseParallax`、`HeightTex`、`ParallaxDepth`、`ShadowStrength`） | Displacement 节点接材质输出的 Displacement，材质设置里选 Displacement and Bump，模型网格要够密（Cycles；脚本：`--relief displace`、`--depth`） |
| 轮廓真的凹凸 | 物体边缘的剪影是锯齿状的砖 | 位移（Nanite 曲面细分）或直接建模；视差做不出剪影 | 同上，真实位移 |
| 每块朝向不同、受光不同 | 相邻的砖一块亮一块暗 | 烘焙时加块面朝向（`macro_normal`） | 同一张法线贴图 |
| 缝里发暗 | 凹处比面暗，和光照方向无关 | AO 乘进底色（示例工程：ORM 的 R 通道 + `AOStrength`） | Principled BSDF 没有 AO 输入：AO 贴图用 Mix（Multiply）乘到 Base Color 上（脚本：`--ao`） |

选法线、视差还是位移：只在正面看 → 法线够了；会斜着看、缝有深度 → 视差（UE）或位移（Blender）；物体边缘要看到凹凸 → 位移或建模。视差的深度和法线强度必须按同一个数算，否则明暗和遮挡对不上。用了真位移就不要再接同一个起伏的法线贴图，否则明暗算了两遍。

## 颜色与质感

| 效果 | 认法 | UE | Blender |
| --- | --- | --- | --- |
| 每块颜色不同 | 砖有深有浅、偏红偏橙 | 画在基础色里 | 同左 |
| 手绘笔触、色斑 | 面上有大块的颜色过渡 | 画在基础色里（生图时照参考图保留） | 同左 |
| 边角磨损掉色 | 凸出的棱比面浅 | 画在基础色里；或用曲率遮罩在材质里提亮（需要多一张遮罩） | Geometry 节点的 Pointiness（仅 Cycles，取决于模型布线）；平铺贴图用贴图里的遮罩 |
| 整体色调、饱和度 | 全图偏暖 / 偏灰 | 实例参数（示例工程：`Tint`、`Saturation`，底色过 `MF_StyleGrade`） | Hue/Saturation 节点、Mix 节点 |
| 哑光 / 反光 | 高光的大小和亮度 | 粗糙度（示例工程：ORM 的 G 通道 + `RoughnessScale`） | Roughness 贴图（Non-Color）接 Principled BSDF |
| 金属 | 反射带颜色、没有漫反射 | 金属度（ORM 的 B 通道） | Metallic |
| 湿、积水 | 局部很光滑、颜色变深 | 遮罩处降粗糙度、压暗底色 | 同左 |

## 多层材料

| 效果 | 认法 | UE | Blender |
| --- | --- | --- | --- |
| 上层剥落露出下层，有厚度 | 上层的断面看得见，下层陷进去 | 离线把各层合成一张统一高度图，再当普通材质用（`tools/ue/build_composite.py`） | 同一套合成后的贴图 |
| 墙面局部要不同（哪里剥落由关卡决定） | 剥落的位置每面墙不一样 | 顶点色或遮罩贴图做混合，按高度过渡（HeightLerp），不要用线性渐变 | 顶点色（Color Attribute 节点）或遮罩贴图 + Mix Shader |
| 表面叠一层东西（苔藓、灰尘、雪、落叶） | 只在朝上的面或凹处出现；去掉它下面的东西还完整 | **覆盖层**：单独一套可平铺贴图，在材质里融合：遮罩 = 结构层的低处（高度图 / AO）× 朝上的程度（世界法线）× 大尺度噪声，减去「覆盖量」参数；按高度过渡（覆盖层自带厚度，比较 结构层高度 与 覆盖层高度 + 覆盖量） | Geometry 节点的 Normal 取 Z 分量 × 高度图做遮罩，Mix Shader |

UE 母材质 `M_EnvSurface` 已有覆盖层（静态开关 `UseOverlay`）：实例配置写 `"overlay": "<贴图组名>"`，参数 `OverlayAmount`（覆盖量）、`OverlayThickness`（边缘毛刺）、`OverlaySharpness`、`OverlayNoiseStrength` / `OverlayNoiseSize`（成片变化）、`OverlayUpFacing`（朝上多长）、`OverlayScale`（覆盖层铺几张）、`OverlayTint`（调色）；长满的缝在视差里被填平。

剥落露底这类固定的多层结构（材质本身就长这样）离线合成；覆盖层（苔藓、雪、灰尘）一律单独做贴图、在材质里融合，覆盖量做成参数。见 SKILL.md「第一步：拆层」。

## 平铺与大面积

| 效果 | 认法 | UE | Blender |
| --- | --- | --- | --- |
| 任意大小的面上单元一样大 | 墙有大有小，砖不能被拉伸 | 世界坐标投影（示例工程：`UseWorldUV`、`TileSize`，按法线主轴选投影面） | Texture Coordinate 的 Object 输出 → Mapping → Image Texture（投影方式选 Box，带 Blend） |
| 曲面、带 UV 的模型 | 圆柱、弧形墙 | 用模型 UV（示例工程：`UseWorldUV` 关，`Tiling`、`TilingU`） | UV 输出 → Mapping |
| 大墙面看不出重复 | 远看没有规律的格子 | 大尺度深浅变化（示例工程：`MacroVariation`、`MacroSize`、`MacroTint`，两层噪声相乘，尺度不取贴图的整数倍） | Noise Texture（大尺度）→ ColorRamp → 乘到 Base Color |
| 无规则材质的重复（地面、草、泥） | 没有砖缝这种结构的表面 | 贴图轰炸（引擎的 Texture_Bombing 函数：分格随机偏移 / 旋转）；有规则排列的砖墙不适用 | 多次采样不同偏移，用噪声混合 |
| 近看不糊 | 贴到脸上仍有细节 | 细节法线（小尺度高频平铺的法线叠加） | 第二张法线用更大的 Scale 叠加 |

### 视差还是置换

先看参考图物体的**轮廓**：边缘是光滑的线（砖墙、石板墙看起来是平的、只有缝凹进去），视差遮蔽就够；边缘是一片片凸起（盖瓦、卵石、粗石墙），立体感来自真实的几何，要用置换。UE 里置换用 `M_EnvSurface_Displaced`（Nanite 曲面细分 + Displacement，UE 5.9 默认开，不改渲染设置）：实例配置 `"displaced": true`、`switches` 里 `UseParallax: false`（一个效果只用一种做法）、`DisplacementDepth`（cm，先小后大，块凸出明显的约块宽的 1/3）。模型要是 Nanite 网格；硬边的方块会在棱上被撕开，用平板或圆滑的曲面。曲面细分是材质级属性，所以单独一个母材质，普通贴图材质不付这个开销。

## 着色方式（风格）

| 效果 | 认法 | UE | Blender |
| --- | --- | --- | --- |
| 明暗分几级、交界硬还是软 | 受光面到背光面是渐变还是台阶 | Toon BSDF 的漫反射曲线（示例工程：`TP_Surface`，横轴是半兰伯特 N·L×0.5+0.5，0.5 是交界线） | EEVEE：Diffuse BSDF → Shader to RGB → ColorRamp |
| 暗部的颜色 | 背光面偏蓝、偏紫还是偏暖 | 曲线暗端的颜色；自阴影颜色（示例工程：`ShadowTint`） | ColorRamp 暗端的颜色 |
| 柔和、不油亮 | 没有明显高光 | 粗糙度高；Toon 的高光关小 | Roughness 高、Specular 低 |
| 描边 | 物体有深色轮廓线 | 后期描边（示例工程的描边渲染），不在表面材质里做 | Freestyle 或反向外壳 |
| 朝光的棱边一道亮边 | 砖 / 石块上沿、左沿一条清楚的亮线，平面是平的一片 | 漫反射曲线在平面所在位置留平台，再往上跨一个台阶到最亮（见下） | ColorRamp 同样做台阶 |

Toon BSDF 没有 AO 输入，AO 和视差自阴影都要乘进底色。

### UE：按太阳角度设计 Substrate NPR 明暗曲线（Toon Profile）

每个材质实例可以有自己的 Toon Profile：在 `materials.json` 的实例里写 `toon_profile`，`ue_build_materials.py` 会建 `TP_<名>` 并挂到实例的 `ToonProfile` 参数上，不影响共用 `TP_Surface` 的其他材质。曲线是 `[[横轴, [r,g,b] 或灰度], ...]`，横轴 = N·L × 0.5 + 0.5，输出直接乘在底色上。

先按预览场景的太阳方向算出几种朝向落在横轴哪里，再定曲线，不要凭感觉拖点。太阳方向 L（指向太阳）由 pitch / yaw 得出：L = −(cos p·cos y, cos p·sin y, sin p)。例：pitch −40、yaw 35，相机从 −X 看圆柱正面（N = (−1,0,0)）：

| 朝向 | N·L | 横轴 | 曲线上该给什么 |
| --- | --- | --- | --- |
| 砖的平面 | 0.63 | 0.81 | 缓坡（约 0.78），平面不乱跳 |
| 上沿倒角（朝上 45°） | 0.90 | 0.95 | 台阶之上，最亮（1.0）→ 亮边 |
| 左沿倒角 | 0.75 | 0.88 | 台阶附近，半亮 |
| 下沿倒角、缝底 | ≈0 | 0.49 | 交界以下，压暗 |
| 圆柱背光侧 | −0.44 | 0.28 | 暗部平台 |

可以作为起点的曲线：0→0.20、0.42→0.26、0.55→0.46、0.65→0.62、0.75→0.72、0.83→0.80、0.88→0.85、0.92→1.0、1.0→1.0。中段不要做成水平平台：曲面（圆柱）的大范围明暗也靠这一段，压平了整体就平。暗端用参考图暗部同色相的暖中性灰（不要偏蓝，乘到暖色底上会发脏）。曲线把整体压暗了多少，用实例的 `Tint` 补回来，再用 `mattool.py score` 对颜色。

要验证曲线有没有生效：临时把它改成两段（如 0.84 以下 0.3、以上 1.0）跑一次预览，画面应该变成强烈的两色。间接光（天光）不受曲线控制，`diffuse_indirect_scale` 调低能让曲线更主导，但会少掉冷色补光、整体偏暗偏黄，一般留 1.0。

## 不属于材质的效果

参考图里这些东西不要试图在贴图或材质里做：

| 效果 | 归谁 |
| --- | --- |
| 整体哪边亮、投影方向、明暗比 | 太阳的角度和强度 |
| 暗部不死黑、带天空的颜色 | 天光的强度和颜色 |
| 整体偏暖 / 偏冷、对比度、饱和度 | 后期调色、曝光 |
| 远处发白发蓝 | 雾 |
| 背景虚化 | 景深 |

Blender 里是太阳灯、世界环境和色彩管理（脚本的 `--sun-*` 参数；色彩管理固定用 Standard）。UE 里由场景风格预设管（`tune_scene_style_stylized.py` → `DA_SceneStyle_Stylized`）。材质调到怎么都对不上时，先检查是不是灯光和后期的问题。`Config/DefaultEngine.ini` 的渲染器设置不动。

## Blender 里搭同一个材质

`tools/blender_material.py` 就是按下面的步骤搭的，一般直接跑脚本；要手工搭或改节点时照这个顺序：

1. Image Texture 节点各接一张贴图；`_BC` 的颜色空间 sRGB，其余 Non-Color
2. `_ORM` 接 Separate Color：R（AO）用 Mix（Multiply）乘到 Base Color，G 接 Roughness，B 接 Metallic
3. `_N` 接 Normal Map 节点再接 Normal。UE 用的法线是 DirectX 约定，Blender 是 OpenGL：先把绿通道反过来（Separate Color → G 做 1 − G → Combine Color）
4. `_H` 接 Displacement 节点的 Height（Midlevel 取缝的高度附近，Scale 取真实深度，单位米）
5. 坐标：Texture Coordinate（Object）→ Mapping（Scale = 1 / 一张贴图覆盖的米数）→ 各 Image Texture；投影方式选 Box

两边看起来不一样时先查这三样：法线绿通道、颜色空间、贴图覆盖的尺寸。
