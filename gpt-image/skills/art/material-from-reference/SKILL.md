---
name: material-from-reference
description: 照参考图做材质：从一张参考图（材质球、渲染图、截图、照片）还原出可平铺的贴图组，并在 Blender 或 UE 里搭成材质，把效果对到和参考图一样。两个软件都适用，用哪个由用户指定，没说就用 Blender。用户给了参考图说「照这个做材质」「还原这个材质」「做一套风格化材质」「材质对不上 / 颜色怪 / 没有层次 / 看得出重复」时使用；也用于决定某个效果该用贴图、材质节点、几何还是灯光来做，以及出基础色 / 高度 / 法线 / ORM / 遮罩贴图。
compatibility: 出图和预览靠插件经面板提供的工具，离开面板基本用不了
metadata:
  agent-panel: panel-only
  agent-panel-tools: blender_material,gptimage_generate,ue_build_materials,ue_preview
---

# 照参考图做材质

目标：放在同样的形状、同样的光下，和参考图分不出来；并且是能铺到任意大小表面上的无缝材质。

## 目标软件

这套做法 Blender 和 UE 都适用。**用哪个由用户指定；用户没说就用 Blender**。用户说「放到 UE 项目里」「在引擎里看」就是 UE；两个都要就两个都做。

- 贴图（基础色、高度、法线、ORM、遮罩）两个软件共用同一套，出图和烘焙的步骤完全一样。
- 不一样的只有三步：搭材质、预览截图、调参数。下面流程里这三步分开写了。
- 开工时在回复里说一句用的是哪个软件；如果是按默认选的 Blender，也说明可以换成 UE。
- 先在一个软件里对到位，再搬到另一个。搬过去之后要重新对一遍，两边的光照模型和调色不一样，参数不能照抄。

三份细则，做到对应步骤时读：

- [texture-maps.md](texture-maps.md)：每张贴图要什么、怎么出图、怎么检查
- [techniques.md](techniques.md)：什么效果用什么技术（Blender 和 UE 各一列，按目标软件看对应的那列）
- [matching.md](matching.md)：怎么把渲染结果对到和参考图一样
- [lessons.md](lessons.md)：经验库，踩过的坑和规则的来由。遇到相似的现象先查这里

修接缝、烘焙、打分、自动校色、参数对比都有现成的工具，见下「工具」。

## 先分清三件事

参考图里看到的东西，来源只有三类，做之前逐项归类，归错了后面怎么调都对不上：

| 来源 | 是什么 | 放在哪 |
| --- | --- | --- |
| 材质本身 | 固有色、色斑、笔触、磨损、缝里的脏污、粗糙度 | 基础色、ORM 贴图 |
| 表面形状 | 砖凸出多少、倒角、每块的倾斜、裂纹、缺口、缝的深浅 | 高度图 → 法线、AO、视差 |
| 光照与镜头 | 哪边亮哪边暗、投影、亮边、环境色、曝光、雾、景深 | 材质的着色方式 + 场景灯光 + 后期 |

**基础色贴图里不放光照**：不画方向性的亮边、暗边、投影、体积明暗。它们由高度图在引擎里实时算出来；画进颜色里，换个光照方向就穿帮，还会和实时明暗叠成两层。可以留的只有材质自己的颜色变化（色斑、笔触、污渍）和缝里很轻的脏色。非金属基础色的亮度保持在 sRGB 30–240 之间，纯黑纯白都不是固有色。

反过来也成立：不能为了「不带光照」把贴图抹成纯色块。手绘笔触、每块砖颜色不同、边角磨损掉色，这些是材质，要留。

## 流程

1. **拆解参考图，先拆层**。把要做的那一个材质单独裁出来（一张图里有多个材质球时每个裁一张），尽量大、尽量清楚，存到 `SourceArt/.../Reference/`。然后写下：
   - **拆层**（最先做，见下「第一步：拆层」）：哪些是结构层（瓦、砖、木板本身），哪些是覆盖在上面的层（苔藓、积雪、灰尘、落叶）。覆盖层不和结构层画进同一张贴图
   - 有几层材料（砖 + 砂浆是两层；灰泥剥落露砖是三层），各层的高低关系
   - 一张贴图铺多大：用物体尺寸量重复单元（「圆柱直径 ≈ 几个行高、几个块宽」），不要从上到下数行数（容易数错，石砖数多了，砖小了 1.33 倍）
   - 大、中、小三级形状各是什么（见下「形状」）
   - 量颜色：对参考图的受光面、背光面、缝，分别取平均色，记成色值（不凭感觉）
   - 光从哪来、明暗交界硬还是软、暗部偏什么颜色
2. **定技术**。按 [techniques.md](techniques.md) 给每个效果选实现方式，先写出来再动手。一个效果只用一种办法实现，不叠两种。
3. **出贴图**。先高度后颜色的原则不变：形状错了，法线和 AO 全错，这时调颜色是白费。用生图时的顺序和提示词见 [texture-maps.md](texture-maps.md)。
4. **烘焙**。法线、AO、粗糙度从高度图离线算，不单独生图。这样几张图逐像素一致。
5. **建材质**（按目标软件）。
   - Blender：用 `tools/blender_material.py` 搭节点（Principled BSDF），见下「Blender 怎么做」。
   - UE：母材质只在脚本里定义，参数全部暴露成实例参数；具体材质是实例 + 配置，见下「UE 怎么做」。
6. **同条件对比**。把材质放到和参考图同样的形状上（参考是圆柱就用圆柱），同样的光照方向，出图，和参考图并排看、量颜色，按 [matching.md](matching.md) 逐项修。
7. **大面积检查**。再放到一面几米宽的墙上看：有没有接缝、看不看得出重复、远看是否糊成一片。
8. **给用户看**。并排图 + 还差在哪。没对上的地方照实说。
9. **把有用的经验写回技能**：发现会改变以后做法、能推广到别的材质的原则时，写进对应的文件，并在 [lessons.md](lessons.md) 记一条来由。工具自身的 bug 修好了就不记，只对这一次有意义的数字、过程不记。改了工具，用这次的图回归一遍。

改了两轮还不见效时停下来，不第三次猜：先弄清指标量的是什么，再做能一次分出对错的对照实验。

## 第一步：拆层（复杂的元素不能全放进一张贴图）

参考图里几种东西叠在一起时，先拆开再做，**不要让生图一次把所有元素画进一张贴图**。例：苔藓盖瓦 = 盖瓦（结构层）+ 苔藓（覆盖层），苔藓像积雪一样是融合上去的。

| 层 | 是什么 | 怎么做 |
| --- | --- | --- |
| 结构层 | 瓦、砖、石板、木板本身，加上缝里露出的底（泥灰、木底板） | 一套贴图（BC / H / N / ORM），生图时明确写「不画苔藓 / 雪 / 灰尘，缝里露出底下的 xx」 |
| 覆盖层 | 苔藓、积雪、灰尘、落叶、水渍这类后来长上去 / 落上去的东西 | 单独一套可平铺贴图（只画这一种东西，满铺、正视），自己的颜色、高度（厚度）、粗糙度 |
| 融合规则 | 覆盖层长在哪、多少 | 在材质里按规则混合：结构层的低处（缝、凹处、高度图 / AO）、朝上的面（世界法线）、大尺度噪声打散；用高度过渡（覆盖层有厚度，填进缝里、盖住低处，边缘按高度咬合，不是线性渐变）；「覆盖量」做成实例参数 |

为什么一定要拆：画在一起时认块分不开（被覆盖的部分和覆盖层一样低），去光照、接缝体检、颜色校正互相干扰，覆盖量不能调，覆盖层也没法复用到别的材质上。

拆完要量比例：覆盖层长在结构层的缝和低处，**缝有多宽决定了覆盖层能长多大**。在参考图上量缝宽 ÷ 块宽（横纵都量），写进结构层的提示词；GPT 画得不准时用 `mattool.py regap` 调。

怎么判断是覆盖层：去掉它，下面的东西还完整（瓦去掉苔藓还是瓦）；它的多少会随环境变（背阴处更多、新房子没有）。剥落露底（灰泥剥落露砖）不是覆盖层，那是固定的多层结构，用离线合成（`build_composite.py`）。

## 形状：大、中、小三级

好材质和差材质的差别主要在形状，不在颜色。每一级都要有，而且幅度依次递减：

| 级别 | 是什么 | 例子（砖墙） | 做错的样子 |
| --- | --- | --- | --- |
| 大 | 轮廓和高低关系，远看也能认出来 | 砖的排列、长短砖混排、每块砖凸出的高度不同、整体倾斜不同 | 每块一样高、一样平，像印上去的 |
| 中 | 边和面的处理 | 倒角宽度、缺角、裂纹、砂浆挤出来的位置 | 边缘一圈软软的鼓包，像枕头 |
| 小 | 表面质感 | 砖面的细颗粒、砂浆里的砂粒 | 满屏噪点，盖过了大形状 |

风格化的要点：大形状夸张（每块的高低、倾斜差别拉大），中形状干净（倒角是清楚的斜面，不是圆鼓包），小细节少而集中（只在局部出现，不平均撒满）。面是平的、转折是清楚的，才有手工雕刻的感觉。

## 颜色

- 颜色跟着形状走：凹处略深略脏、凸出的边角略浅（磨损掉色），幅度小。这是固有色的变化，不是光照。
- 每个单元（每块砖、每块木板）颜色要有差别：色相偏一点、深浅差一点。全都一个颜色看起来就是假的。
- 用参考图量出来的色值校准，不靠生图给的颜色。量受光面的色值时要记得它是「固有色 × 光照」的结果，固有色通常比它亮、比它灰。
- 粗糙度最后做，从已有的高度和遮罩得出：凹处、砂浆更粗糙，被磨过的凸出边角略光滑。全图一个粗糙度值会显得塑料。

## 无缝与大面积

- 贴图必须四方连续。生图不保证无缝，每张都要量接缝误差（见 texture-maps.md），不合格就修或重出。
- 贴图铺多大按真实尺寸定（一张砖墙贴图覆盖约 1 米），用世界坐标铺，不依赖模型的 UV，这样放到任意大小的墙上砖都一样大。
- 一张贴图里不能有特别显眼的独特元素（一块特别白的砖、一条特别长的裂纹），铺开后一眼就看出重复。
- 大面积上再叠一层大尺度的深浅变化打散重复，尺度不能是贴图的整数倍。

## 常见错误

| 现象 | 原因 | 改法 |
| --- | --- | --- |
| 砖一个平度、没层次 | 多层材料各算各的，没有统一的高度场；或每块高度一样 | 所有层合成一张高度图，再从它算法线 / AO / 视差 |
| 砖像枕头、发胖 | 倒角太宽太圆，或把大尺度坡度放得太大 | 面保持平，倒角收窄；降低块面朝向的强度 |
| 颜色发脏、发紫 | 影子色、明暗曲线暗端偏蓝，乘到暖色上 | 暗部用暖一点的中性色；量参考图暗部的色相来定 |
| 缝是黑的空槽 | 缝里没有材料 | 缝里填砂浆：有自己的高度、颜色和颗粒 |
| 贴图平涂、像矢量图 | 生图时用文字描述了一遍参考图，还写了「纯色、均匀」 | 用照参考图出图的方式，只写差异（见 texture-maps.md） |
| 换个光照方向就不对 | 光照画进了基础色 | `mattool.py delight` 去掉；去不干净再重出去光照的基础色 |
| 看得出重复 | 没有大尺度变化，或贴图里有显眼的独特元素 | 加大尺度变化；去掉显眼元素 |
| 近看有立体感、斜着看是平的 | 只有法线，没有视差 / 位移 | 加视差遮蔽或位移 |
| 「像一个平面盖了一张纹理」，参考像真的模型 | 参考的立体感来自轮廓和自投影，视差改不了轮廓 | 参考边缘是凸起的就用置换（`M_EnvSurface_Displaced`，见 techniques.md「视差还是置换」） |
| 调了半天越调越偏 | 一次改了好几样，或对比条件不一样 | 一次改一样；同形状、同光照、同机位对比；每轮用 `mattool.py score` 看分数涨没涨 |
| 形状分怎么调都不动 | 单元大小不对，或打分的两个框覆盖的比例不同 | 两个框框物体上同样比例的区域；用「圆柱直径 ≈ 几个砖行高」核对单元大小，先改 TileSize（见 matching.md） |
| 贴图边缘有一条线 | 生图出的贴图不无缝 | `mattool.py seamfix` |
| 平铺后接缝处一列短方砖、或半截砖颜色对不上 | 生图左右两边不是同一块砖的两截，裁切对不齐每行的竖缝 | `mattool.py seamcheck` 确认；错开半张让 GPT 修中间十字带，见 texture-maps.md「检查」 |

## Blender 怎么做（默认）

`tools/blender_material.py` 在后台用一套贴图搭好材质、生成预览模型、打光、渲染出图，不用开界面：

```powershell
$blender = "<Blender 的安装路径>\blender.exe"
& $blender -b --python <本技能目录>/tools/blender_material.py -- `
    --textures SourceArt/Environment/StylizedMaterials/Textures/Final --name T_Stylized_RedBrick `
    --out 预览.png --shape cylinder --tile 1.0 --depth 0.025
```

| 参数 | 作用 |
| --- | --- |
| `--textures` `--name` | 贴图目录和前缀，按 `<名>_BC / _H / _N / _ORM` 找，只有 `_BC` 必需 |
| `--shape` | `cylinder`（默认，一圈正好 4 张贴图）或 `wall`（3×2 张，大面积检查用） |
| `--tile` | 一张贴图覆盖多少米 |
| `--depth` `--midlevel` | 高度图的真实深度（米）和算作原表面的灰度 |
| `--relief` | `displace`（默认）：真位移，轮廓也有凹凸，这时不接法线贴图；`normal`：只用法线贴图，快 |
| `--sun-yaw` `--sun-pitch` `--sun-strength` | 太阳水平角（0 = 从相机这边照，正偏右、负偏左）、仰角、强度；按参考图的受光方向设 |
| `--ao` | AO 乘到基础色上的强度 |
| `--size` `--samples` | 出图尺寸、采样数 |
| `--save` | 另存 `.blend`，交给用户在 Blender 里打开继续调 |

- 渲染用 Cycles，色彩管理用 Standard（Filmic / AgX 会改颜色和对比，没法和参考图直接比色）。
- 法线贴图是按 UE 的 DirectX 约定烘的，脚本接进 Blender 前已经把绿通道反过来。
- 脚本搭的是通用的 PBR 材质。要卡通明暗（色阶、暗部偏色）时在它的基础上改，做法见 techniques.md「着色方式」。
- 调参数就是改命令行参数重跑；脚本里没有的效果（大尺度变化、多层混合）在 `--save` 出来的工程里加节点，稳定后再补进脚本。
- `.blend` 走 LFS；预览图和临时工程放临时目录，不入库。

## 工具（`tools/`）

都在技能目录的 `tools/` 下，Blender / UE 通用的只依赖 Pillow 和 numpy。输出有中文，Windows 下先设 `$env:PYTHONIOENCODING = "utf-8"`。

| 要做什么 | 用哪个 | 说明 |
| --- | --- | --- |
| 去掉基础色里画进去的光照 | `mattool.py delight <基础色> <高度图> --out <输出>` | 用对齐的高度图坡度拟合出方向性明暗再除掉，笔触色斑、块间颜色差别都保留；不耗生图额度，先用它，去不干净再让 GPT 重出 |
| 量重复单元的大小（横、纵分别） | `mattool.py unitsize <参考图> <渲染图> --ref cx,直径,y0,y1 --render cx,直径,y0,y1` | 在圆柱正中求亮度周期、按直径换算，给出 TileSize / TileAspect 该乘的系数。人眼数单元常差 1.3 倍 |
| 调整按列 / 行对齐的块之间的缝宽 | `mattool.py regap <基础色> <高度图> --out-dir <目录> --gap 0.45 [--axis x\|y]` | 「缝宽 ÷ 块宽」按缝芯量（和肉眼一致），块以中心收窄 / 放宽、缝里补原来的底层，两张图同一映射。精确比例 GPT 不太听时用；拆层后覆盖层长在缝里，缝宽决定覆盖层的面积 |
| 块状材料的接缝体检：是图的问题还是脚本能修 | `mattool.py seamcheck <基础色> <高度图> [--out 错开半张.png]` | 查接缝上对不上的半截块、碎条（图的问题 → 错开半张让 GPT 修中间十字带）和截短的块（upres 会合并），给出结论。seamfix 之后、upres 之前跑 |
| 把生图出的贴图修成无缝 | `mattool.py seamfix <基础色> <高度图> --out-dir <目录>` | 找上下、左右都接得上的裁切范围，裁出来、把边缘过渡好、拉回原尺寸。同一材质的几张图一起传，保持对齐。传了高度图时避开会截出短块的裁法；已经接得上的方向不裁 |
| 从基础色 + 高度图烘整套贴图 | `mattool.py bake --bc … --height … --out-dir … --name …` | 出 `_BC / _H / _N / _ORM`。`--depth` `--tile` 决定法线强度（和位移 / 视差一致）；`--color` 校正固有色 |
| 加强风格化的颜色层次 | `bake` 的 `--edge-wear 0.12`、`--cavity 0.15` | 棱角磨损提亮、缝里积灰压暗：按高度图的凸凹加在基础色上，是材质本身的颜色变化，不是光照 |
| 出 4K / 8K 的高清贴图（砖、石板、瓷砖、木板这类「块 + 缝」） | `upres.py --bc … --height … --out-dir … --name … --size 8192` | 生图最多约 1254 像素，放大只会更糊，高度图的颗粒还会被法线放大成坑坑洼洼。upres 只从生图里取每块的轮廓、颜色、大起伏，在目标分辨率下重建：块面平滑、倒角清楚，缝里的砂浆用程序生成砂粒、小石子、气孔和贴砖的弧面。8K 约 1 分钟、4 GB 内存。常调：`--color`（块的固有色）、`--mortar-color`、`--smooth` / `--sculpt`（块面多平）、`--bevel`、`--mortar-grain`；比典型块短很多的块会和隔壁合并（`--min-unit`）；块与块之间的深浅冷暖差别用 `--unit-spread` 放大（1.5–2.5）。`--form-scale` 调大能保住块的大形状（拱形）。**只适合块面平整 + 缝清楚的材质**（砖、石板、瓷砖）：它按高度阈值重新切块、重画块面，形状复杂的块（瓦的卷边、重叠）会被切坏——这类直接用生图 `mattool.py bake` 烘到 2K；拿不准就把重建结果和原图并排比，原图更像就别重建。先 delight、seamfix 再 upres |
| 每块的朝向不够明显 | `bake` 的 `--macro-normal 50` | 加强每块的整体倾斜；太大变枕头 |
| 一眼看全一套贴图 | `mattool.py sheet --dir <目录> --name <名> 总览.png` | 基础色、高度、法线、AO、粗糙度拼成一张，再用 Read 看 |
| 给效果打分、找出差在哪 | `mattool.py score <参考图> <渲染图> --ref-box … --box …` | 颜色（按亮度五档的 ΔE）、明暗对比、饱和度、细节 / 小 / 中 / 大四级形状的强弱、重复单元的行数；每项给出差距和该改什么，最后一个总分 |
| 按参考图自动校正固有色 | `mattool.py colorfix <基础色> <参考图> <渲染图> <输出> --ref-box … --box …` | 按「参考 ÷ 当前渲染」的比例缩放基础色；重新渲染后再打分，两三轮收敛 |
| 出一张预览 | `blender_material.py`（见上「Blender 怎么做」） | 圆柱约 5 秒一张 |
| 一个参数试几个值并排对比 | `sweep.py --param depth --values 0.01,0.025,0.04 --ref <参考图> --ref-box … --score --out 对比.png -- --textures … --name …` | 每个值渲染一张，和参考图拼成一排，可顺便标上总分。三个值约 10 秒。可试的参数就是 `blender_material.py` 的参数：`depth`、`tile`、`midlevel`、`ao`、`sun-yaw`、`sun-pitch`、`sun-strength`、`saturation`、`brightness`、`roughness`、`relief` |
| 裁参考图、并排图、量颜色、查接缝、查基础色里有没有光照 | 生图技能 `gpt-image` 目录下的 `tools/imgtool.py` | `crop`、`compare`、`colors`、`sample`、`seam`、`tile`、`offset`、`light` |

怎么用这些工具走一轮：

1. 生图拿到基础色和高度图 → `imgtool.py light` 查光照，有就 `mattool.py delight` → `mattool.py seamfix` 修接缝 → 块状材料再 `mattool.py seamcheck`（报图的问题就错开半张让 GPT 修）→ `mattool.py bake` 烘焙（要 4K / 8K 或近看嫌糙：块状材料用 `upres.py`）→ `sheet` 看一眼。
2. `blender_material.py` 出预览 → `score` 打分（两边都用 box 框在材质上，不带背景和物体边缘）。
3. 看分最低的一项：单元大小不对先改 `--tile`；颜色不对用 `colorfix` 或改 `--color`；形状、对比不对用 `sweep.py` 试 `depth`、`ao`、太阳角度，挑分高且并排图看着对的那个。
4. 一轮只改一类，改完再 `score`。分数涨了且并排图确实更像才算改对。

打分的边界：它比的是统计量（颜色分布、各尺度的明暗起伏），不是逐像素对比。分高不等于一样，笔触的画法、每块的形状像不像，仍然要看并排图。参考图比渲染图糊时「细节」一项会偏高，属于正常。

## UE 怎么做（用户指定时）

整条 UE 流水线的脚本都在技能的 `tools/ue/` 里，换工程也能带走：

| 脚本 | 做什么 | 在哪跑 |
| --- | --- | --- |
| `build_maps.py` | 单层材质：从生图的基础色 + 高度图烘出 `_BC / _H / _N / _ORM`（另有填砂浆、块面朝向、颜色校正） | 命令行 |
| `build_composite.py` | 多层材质：按遮罩把几层材料合成一张统一高度图再烘焙（灰泥剥落露砖这类） | 命令行 |
| `materials.example.json` | 上面两个脚本和 UE 实例的配置示例（本项目红砖、灰泥砖的实际配置） | — |
| `build_env_surface.py` | 母材质 `M_EnvSurface`：世界坐标铺贴图、视差遮蔽 + 自阴影、大尺度变化、Toon 明暗 | 编辑器（被下面的脚本 import） |
| `style_lib.py` | 建材质节点的小工具和统一调色 / Toon 明暗（`build_env_surface.py` 依赖它） | 编辑器 |
| `ue_build_materials.py` | 导入贴图、重建母材质、按配置建材质实例；实例配置里有 `toon_profile` 时另建该实例自己的 Toon Profile（`TP_<名>`，Substrate NPR 明暗，曲线怎么定见 techniques.md） | 编辑器 |
| `ue_preview.py` | 导入 + 建实例 + 摆圆柱和墙的预览关卡 + 截三张图后退出 | 独立编辑器进程 |
| `tune_scene_style_stylized.py` | 预览场景的灯光、天光、曝光、后期（场景风格预设） | 编辑器（`ue_preview.py` 自动调用） |

配置（环境变量）：

| 变量 | 作用 | 默认（本项目） |
| --- | --- | --- |
| `MATERIAL_KIT` | 材料目录：下面有 `Textures/{BaseColor,Height,Final}` 和 `materials.json`（或 `Scripts/materials.json`） | `SourceArt/Environment/StylizedMaterials` |
| `MATERIAL_CONTENT` | 贴图和材质实例放在哪个内容目录 | `/Game/Environment/StylizedMaterials` |
| `MATERIAL_DEFAULT` | 母材质的默认贴图组 | 配置里第一个实例的 `maps` |
| `MATERIAL_PREVIEW_MAP` | 预览关卡 | `/Game/Maps/StylizedMaterials/L_StylizedPreview` |
| `STYLIZED_PREVIEW` | 预览哪个实例 | 配置里第一个 |

```powershell
$ue = "<本技能目录>/tools/ue"
python "$ue/build_maps.py" RedBrick                    # 烘焙单层材质（在工程根目录跑）
python "$ue/build_composite.py" PlasterBrick           # 烘焙多层材质
$env:STYLIZED_PREVIEW = "RedBrick"                      # 预览：起一个独立编辑器，截图后自动退出
& "<UE>/Engine/Binaries/Win64/UnrealEditor.exe" <工程名>.uproject -ExecCmds="py <tools/ue/ue_preview.py 的绝对路径>"
```

截图在 `Saved/Screenshots/WindowsEditor/StylizedPreview_<名>_{Cylinder,Overview,Grazing}.png`（Grazing 是贴着墙斜看的近景，查砖面和缝的细节）。本项目要先拉起 ZenServer（`Tools/StartEditor.ps1 -ZenOnly`），并用 `-ExecCmds` 而不是 `-ExecutePythonScript`（后者跑完脚本立即退出，等不到截图）。一次约 2 分钟，超过 10 分钟就是卡住了：按命令行找到自己起的编辑器进程结束掉，再查日志。

- 导入新贴图时会弹「纹理 xx_N 已被导入为法线贴图」：设置是对的，**不要点「恢复」**（会把法线贴图改坏）。导入脚本按后缀把贴图设置全部显式设好并核对，不依赖这个自动识别。
- 预览脚本退出前会存盘：换网格、换材质之前想清楚会不会连带改到共享资产（比如地面换成 Nanite 网格，引擎会给地面材质加标记并被存下来）。

换到别的工程要先有的东西（`build_env_surface.py` 开头也写了）：

- 渲染设置开 Substrate（Toon BSDF 是 Substrate 节点）
- `style_lib.py` 用到的调色函数 `MF_StyleGrade` 和全局参数 `MPC_Style`（本项目由 `SourceArt/Rendering/Scripts/build_stylized_materials.py` 建，规范见 `docs/rendering/material-standard.md`）
- 一张可平铺的块状噪声贴图（`build_env_surface.py` 的 `MACRO_NOISE`）
- 场景风格（`TkSceneStyleActor` 和 `DA_SceneStyle_Playground`）可选：没有时 `ue_preview.py` 只摆太阳、天空、天光、雾，用引擎默认值；地面材质找不到时用引擎的基础材质

本项目在 `SourceArt/` 下还有这几个脚本的工程副本（`SourceArt/Environment/StylizedMaterials/Scripts/`、`SourceArt/Rendering/Scripts/`），功能相同，区别只是路径写死在本工程。改了一边要同步另一边；新工程只用技能里这一份。

UE 的约束：不手改 `Content/` 下的二进制资产；母材质只在脚本里定义；数值都做成实例参数或配置；贴图和 `.uasset` 走 LFS。

两个软件共用的部分（参考图、生图原图、烘焙结果、`materials.json`、`build_maps.py`、`build_composite.py`）放在材料目录里；Blender 直接读 `Textures/Final` 下烘好的贴图。生图用 `gpt-image` 技能（GPT 生图插件的 `gptimage_generate` 工具），耗的是用户的额度，只出需要的。

## 参考资料

写这份技能时参考的公开资料（通用做法；具体数值以参考图和本项目实测为准）：

- [The PBR Guide, Part 2（Adobe）](https://www.adobe.com/learn/substance-3d-designer/web/the-pbr-guide-part-2)：基础色不含光照、非金属亮度范围
- [Procedural Materials: From Big to Small（80 Level）](https://80.lv/articles/procedural-materials-from-big-to-small)：大中小形状、先定高度再做颜色和粗糙度
- [Breakdown: Creating Five Stylized Materials in Substance 3D & UE5（80 Level）](https://80.lv/articles/breakdown-creating-five-stylized-materials-in-substance-3d-ue5/)：从 AO / 凹腔遮罩做颜色变化、引擎里用视差增加深度、导出后在引擎里核对
- [Tutorial: Texture Cell Bombing in Unreal Engine 5（80 Level）](https://80.lv/articles/tutorial-texture-cell-bombing-in-unreal-engine-5)：打散平铺重复
- [UE5 Texture Cell Bomb Material Function（Epic 论坛）](https://forums.unrealengine.com/t/ue5-texture-cell-bomb-material-function-tech-talk/542750)：贴图轰炸的采样器和导数注意事项
- [Texels Per Meter（CRYENGINE 文档）](https://cryengine.com/docs/static/engines/cryengine-5/categories/23756816/pages/52199429)：贴图密度约 512 像素 / 米的常见基准
- [Working with normals（Adobe）](https://helpx.adobe.com/substance-3d-integrations/3d-applications/modo/working-with-normals.html)：法线贴图 OpenGL / DirectX 绿通道约定
