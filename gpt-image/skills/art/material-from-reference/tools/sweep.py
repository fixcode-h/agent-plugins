"""一个参数取几个值，各渲染一张，和参考图拼成一排对比（用 Blender 后台渲染）。

用法：
  python sweep.py --param depth --values 0.01,0.025,0.04 --out 对比.png [--ref 参考图.png] [--ref-box x0,y0,x1,y1]
                  [--score] [--box x0,y0,x1,y1] [--blender <blender.exe>] -- <blender_material.py 的其余参数>

  --param / --values   要试的参数（blender_material.py 的参数名，不带 --）和几个取值
  --ref / --ref-box    参考图（可裁一块），放在最左边
  --score              每张图顺便用 mattool.py score 打分，把总分标在图上（需要 --ref）
  --box                打分时取渲染图的哪一块，默认 0.36,0.3,0.64,0.7（圆柱预览的中间部分）。
                       打分只比材质本身：--ref-box 和 --box 都要框在材质上，不要带进背景、地面和物体边缘
  -- 之后              原样传给 blender_material.py（--textures、--name 必填；不要写 --out 和正在试的那个参数）

例：试三个位移深度
  python sweep.py --param depth --values 0.01,0.025,0.04 --ref ref.png --out depth.png -- --textures Textures/Final --name T_Stylized_RedBrick

为了快，默认用小图、低采样（--size 600x660 --samples 24），在 -- 之后可以自己改。
Blender 的位置：--blender，或环境变量 BLENDER，或自动在 Program Files 和 PATH 里找。
"""
import glob
import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

from PIL import Image, ImageDraw

HERE = Path(__file__).resolve().parent


def find_blender(given):
    if given:
        return given
    if os.environ.get("BLENDER"):
        return os.environ["BLENDER"]
    found = []
    for root in ("C:/Program Files", "D:/Program Files", "E:/Program Files"):
        found += glob.glob(f"{root}/Blender Foundation/*/blender.exe")
    if found:
        return sorted(found)[-1]
    exe = shutil.which("blender")
    if exe:
        return exe
    raise SystemExit("找不到 Blender：用 --blender 指定 blender.exe 的路径，或设环境变量 BLENDER")


def main():
    argv = sys.argv[1:]
    passthrough = []
    if "--" in argv:
        i = argv.index("--")
        argv, passthrough = argv[:i], argv[i + 1:]
    o = {"param": None, "values": None, "out": None, "ref": None, "ref_box": None, "box": None, "blender": None, "score": False}
    i = 0
    while i < len(argv):
        k = argv[i][2:].replace("-", "_")
        if k == "score":
            o["score"] = True
            i += 1
        else:
            o[k] = argv[i + 1]
            i += 2
    if not (o["param"] and o["values"] and o["out"]) or "--textures" not in passthrough:
        raise SystemExit(__doc__)
    blender = find_blender(o["blender"])
    base = ["--size", "600x660", "--samples", "24"] + passthrough  # 后面的同名参数覆盖前面的
    values = [v.strip() for v in o["values"].split(",") if v.strip()]
    tmp = Path(tempfile.mkdtemp(prefix="matsweep_"))

    tiles = []
    if o["ref"]:
        ref = Image.open(o["ref"]).convert("RGB")
        if o["ref_box"]:
            v = [float(x) for x in o["ref_box"].split(",")]
            if max(v) <= 1.0:
                v = [v[0] * ref.size[0], v[1] * ref.size[1], v[2] * ref.size[0], v[3] * ref.size[1]]
            ref = ref.crop(tuple(int(x) for x in v))
        tiles.append(("reference", ref))

    for v in values:
        png = tmp / f"{o['param']}_{v}.png"
        cmd = [blender, "-b", "--python", str(HERE / "blender_material.py"), "--"] + base + ["--" + o["param"].replace("_", "-"), v, "--out", str(png)]
        r = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace")
        if not png.exists():
            tail = "\n".join((r.stdout + r.stderr).splitlines()[-12:])
            raise SystemExit(f"{o['param']}={v} 渲染失败：\n{tail}")
        label = f"{o['param']}={v}"
        if o["score"] and o["ref"]:
            cmd = [sys.executable, str(HERE / "mattool.py"), "score", o["ref"], str(png)] + (["--ref-box", o["ref_box"]] if o["ref_box"] else []) + ["--box", o["box"] or "0.36,0.3,0.64,0.7"]
            s = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace", env={**os.environ, "PYTHONIOENCODING": "utf-8"})
            m = re.search(r"总分 (\d+)", s.stdout)
            if m:
                label += f"  score {m.group(1)}"
                print(f"{o['param']}={v}：总分 {m.group(1)}")
        tiles.append((label, Image.open(png).convert("RGB")))

    h = max(im.size[1] for _, im in tiles)
    tiles = [(t, im.resize((round(im.size[0] * h / im.size[1]), h), Image.LANCZOS)) for t, im in tiles]
    gap, bar = 8, 26
    sheet = Image.new("RGB", (sum(im.size[0] for _, im in tiles) + gap * (len(tiles) - 1), h + bar), (30, 30, 30))
    x = 0
    draw = ImageDraw.Draw(sheet)
    for label, im in tiles:
        sheet.paste(im, (x, bar))
        draw.text((x + 6, 7), label, fill=(255, 255, 255))
        x += im.size[0] + gap
    sheet.save(o["out"])
    shutil.rmtree(tmp, ignore_errors=True)
    print(f"对比图（从左到右：{'、'.join(t for t, _ in tiles)}）→ {o['out']}")


if __name__ == "__main__":
    main()
