# 让 ChatGPT 出 Blender 模型

`gptimage_generate` 加 `blender_model: true`：Dot 在自己的沙箱里用 Blender 按图建模，把 `.blend` 附在回复里（也可能是 `.glb`、`.fbx`、`.obj`、`.zip`）。插件取回后存在图片旁边，结果的 `models` 列出 `path`、`name`、`kind`、`kb`。一律走 Dot，一次一件排队，只在用户要模型时加。

## 怎么要

- **边出图边要模型**：需求单照常写，加 `blender_model: true`。
- **照已有的图建模**：`reference_images` 传那张图，`raw: true`、`blender_model: true`，`prompt` 写「把附件这张图做成可编辑的 Blender 模型」。这时回复里可以没有新图。
- **插件会自动加的要求**（不用自己写）：
  - 先把图拆成部件清单，照清单一比一还原，不简化不添加，做完从原图角度渲一张对照图；
  - PBR 材质，每种表面一套 BaseColor、Roughness、Normal，金属加 Metallic，贴图打包进文件；
  - 单位米、Z 朝上、原点在底面中心或拼接点；UV 不重叠；不留 n-gon、重复顶点、没应用的修改器；拼接点用 `SOCKET_` 空物体。
- **用户另有要求**（面数上限、碰撞体、拼接网格的尺寸）写进 `extra`。
- **没拿到模型**：`notes` 会写原因。先看它附带的话，可能只给了脚本或说做不了；可以按「照已有的图建模」再要一次。

## 验收

模型是按图估出来的，两件事都要查：

1. **还原度**：把它附的对照图（没有就自己从同角度渲一张，见下）和原图并排看轮廓、比例、部件数量、颜色花纹。对不上不算完成：用 `gptimage_edit`（带 `blender_model: true`）把原图和对照图一起给它，写清哪里不一样，让它改模型。
2. **能不能进引擎**：跑只读的检查脚本：

   ```bash
   blender -b <模型.blend> --python <技能目录>/tools/blendcheck.py
   ```

   它列出这些问题：没有 UV、多余的材质槽、没应用的修改器和变换、n-gon、重复顶点、开口面片、通用名字、重叠摆放、拼接点和碰撞体，以及材质的毛病（没用 Principled BSDF、基础色或法线没接贴图、色彩空间不对、金属度用了中间值、贴图尺寸不是 2 的幂）。

小毛病自己用 bpy 修（合并顶点、应用修改器、Smart UV Project、改名），比反复让 ChatGPT 重做快。贴图缺了或糊了，用 `gptimage_generate` 单独出（可平铺的材质见技能 `material-from-reference`）。

## 用本机 Blender 处理

写一个 `.py` 放临时目录，在后台跑 `blender -b <模型.blend> --python <脚本>.py`。`blender` 不在 PATH 时问用户装在哪，Windows 一般是 `C:\Program Files\Blender Foundation\Blender <版本>\blender.exe`。改完用 `bpy.ops.wm.save_as_mainfile(filepath=…)` 另存，不覆盖 ChatGPT 给的原件。

列出物体尺寸，再渲一张对照图：

```python
import bpy
for o in bpy.data.objects:
    print(o.name, o.type, tuple(round(v, 3) for v in o.dimensions))
s = bpy.context.scene
s.render.engine = "CYCLES"; s.cycles.samples = 32
s.render.filepath = r"<和模型同目录>/<名字>_render.png"
bpy.ops.render.render(write_still=True)
```

- 场景里没有相机时先加一个对准模型：`bpy.ops.object.camera_add`，再设 `scene.camera`。
- 合进另一份 `.blend`：在那份文件里用 `bpy.data.libraries.load(path, link=False)` 追加物体。
- 交给引擎：`bpy.ops.export_scene.fbx` 或 `export_scene.gltf`（贴图已打包时 glTF 会一起带上）。
- 用户要自己看：把路径给用户，在 Blender 里打开。
