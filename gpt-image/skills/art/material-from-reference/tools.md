# 预览和工具

都在技能目录的 `tools/` 下，只依赖 Pillow 和 numpy（`blender_material.py`、`sweep.py` 另要本机装 Blender）。下面的 `<技能目录>` 是 SKILL.md 所在的目录。输出有中文，Windows 下先设 `$env:PYTHONIOENCODING = "utf-8"`。

## 出预览：`blender_material.py`

`tools/blender_material.py` 在后台用一套贴图搭好材质、生成预览模型、打光、渲染出图，不用开界面：

```powershell
$blender = "<Blender 的安装路径>\blender.exe"
& $blender -b --python <技能目录>/tools/blender_material.py -- `
    --textures <贴图目录> --name <贴图名前缀> `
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
- 调参数就是改命令行参数重跑；脚本里没有的效果（大尺度变化、多层混合）在 `--save` 出来的工程里加节点。
- 预览图和临时工程放临时目录，不入库；要留下的 `.blend` 按项目自己的版本管理规矩放（大文件走 LFS 的走 LFS）。

## 贴图工具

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
| 一眼看全一套贴图 | `mattool.py sheet --dir <目录> --name <名> 总览.png` | 基础色、高度、法线、AO、粗糙度拼成一张，再打开看 |
| 给效果打分、找出差在哪 | `mattool.py score <参考图> <渲染图> --ref-box … --box …` | 颜色（按亮度五档的 ΔE）、明暗对比、饱和度、细节 / 小 / 中 / 大四级形状的强弱、重复单元的行数；每项给出差距和该改什么，最后一个总分 |
| 按参考图自动校正固有色 | `mattool.py colorfix <基础色> <参考图> <渲染图> <输出> --ref-box … --box …` | 按「参考 ÷ 当前渲染」的比例缩放基础色；重新渲染后再打分，两三轮收敛 |
| 出一张预览 | `blender_material.py`（见上「出预览」） | 圆柱约 5 秒一张 |
| 一个参数试几个值并排对比 | `sweep.py --param depth --values 0.01,0.025,0.04 --ref <参考图> --ref-box … --score --out 对比.png -- --textures … --name …` | 每个值渲染一张，和参考图拼成一排，可顺便标上总分。三个值约 10 秒。可试的参数就是 `blender_material.py` 的参数：`depth`、`tile`、`midlevel`、`ao`、`sun-yaw`、`sun-pitch`、`sun-strength`、`saturation`、`brightness`、`roughness`、`relief` |
| 裁参考图、并排图、量颜色、查接缝、查基础色里有没有光照 | 技能 `gpt-image` 目录下的 `tools/imgtool.py`（和本技能同级） | `crop`、`compare`、`colors`、`sample`、`seam`、`tile`、`offset`、`light` |

## 走一轮

1. 生图拿到基础色和高度图 → `imgtool.py light` 查光照，有就 `mattool.py delight` → `mattool.py seamfix` 修接缝 → 块状材料再 `mattool.py seamcheck`（报图的问题就错开半张让 GPT 修）→ `mattool.py bake` 烘焙（要 4K / 8K 或近看嫌糙：块状材料用 `upres.py`）→ `sheet` 看一眼。
2. `blender_material.py` 出预览 → `score` 打分（两边都用 box 框在材质上，不带背景和物体边缘）。
3. 看分最低的一项：单元大小不对先改 `--tile`；颜色不对用 `colorfix` 或改 `--color`；形状、对比不对用 `sweep.py` 试 `depth`、`ao`、太阳角度，挑分高且并排图看着对的那个。
4. 一轮只改一类，改完再 `score`。分数涨了且并排图确实更像才算改对。

打分的边界：它比的是统计量（颜色分布、各尺度的明暗起伏），不是逐像素对比。分高不等于一样，笔触的画法、每块的形状像不像，仍然要看并排图。参考图比渲染图糊时「细节」一项会偏高，属于正常。
