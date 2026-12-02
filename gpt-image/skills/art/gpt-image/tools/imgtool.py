"""生图前后常用的图片小工具（只依赖 Pillow 和 numpy）。

  python imgtool.py info    <图>                         尺寸、模式、有没有透明通道、平均色
  python imgtool.py crop    <图> <x0,y0,x1,y1> <输出>     裁出参考图里要用的那一块（坐标可以是像素，也可以是 0–1 的比例）
  python imgtool.py compare <图A> <图B> [...] <输出>      并排拼成一张图（各自缩放到同样高度），对照参考图用
  python imgtool.py colors  <图> [x0,y0,x1,y1]           按亮度分五档的平均色（色值、色相、饱和度、明度）
  python imgtool.py sample  <图> <x,y> [<x,y> ...]        取几个点周围的平均色
  python imgtool.py seam    <图>                         平铺接缝误差（左右、上下），0.03 以下看不出，超过 0.05 有线
  python imgtool.py tile    <图> <输出> [n]               平铺 n×n（默认 2）看接缝和重复感
  python imgtool.py offset  <图> <输出>                   错开半张：原来的四条边移到中间，方便看 / 修接缝
  python imgtool.py light   <基础色> <高度图>              基础色里有没有画进光照（和高度图各方向打光的相关性）
  python imgtool.py alpha   <图>                         透明背景是否合格（透明像素占比、有没有半透明的脏边）
"""
import colorsys
import sys

import numpy as np
from PIL import Image


def load(path, mode="RGB"):
    return Image.open(path).convert(mode)


def box_of(text, size):
    v = [float(x) for x in text.split(",")]
    if len(v) != 4:
        raise SystemExit("区域写成 x0,y0,x1,y1")
    if max(v) <= 1.0:  # 0–1 的比例
        v = [v[0] * size[0], v[1] * size[1], v[2] * size[0], v[3] * size[1]]
    return tuple(int(round(x)) for x in v)


def describe(c):
    h, s, v = colorsys.rgb_to_hsv(*(np.clip(c, 0, 255) / 255.0))
    return "#%02X%02X%02X  色相 %3.0f°  饱和度 %.2f  明度 %.2f" % (*np.clip(c, 0, 255).astype(int), h * 360, s, v)


def lum(a):
    return a[..., 0] * 0.299 + a[..., 1] * 0.587 + a[..., 2] * 0.114


def cmd_info(path):
    im = Image.open(path)
    print(f"{im.size[0]}×{im.size[1]}  模式 {im.mode}  格式 {im.format}")
    a = np.asarray(im.convert("RGB"), float)
    print("平均色 " + describe(a.reshape(-1, 3).mean(0)))
    if "A" in im.getbands():
        al = np.asarray(im.getchannel("A"), float) / 255
        print(f"透明通道：完全透明 {100 * (al < 0.02).mean():.1f}%，不透明 {100 * (al > 0.98).mean():.1f}%")
    else:
        print("没有透明通道")


def cmd_crop(path, box, out):
    im = Image.open(path)
    b = box_of(box, im.size)
    im.crop(b).save(out)
    print(f"裁出 {b} → {out}（{b[2] - b[0]}×{b[3] - b[1]}）")


def cmd_compare(paths, out):
    ims = [load(p) for p in paths]
    h = min(max(im.size[1] for im in ims), 1024)
    ims = [im.resize((max(1, round(im.size[0] * h / im.size[1])), h), Image.LANCZOS) for im in ims]
    gap = 8
    sheet = Image.new("RGB", (sum(im.size[0] for im in ims) + gap * (len(ims) - 1), h), (40, 40, 40))
    x = 0
    for im in ims:
        sheet.paste(im, (x, 0))
        x += im.size[0] + gap
    sheet.save(out)
    print(f"并排图（从左到右：{'、'.join(paths)}）→ {out}")


def cmd_colors(path, box=None):
    im = load(path)
    if box:
        im = im.crop(box_of(box, im.size))
    a = np.asarray(im, float).reshape(-1, 3)
    l = lum(a)
    print(f"{path}（{im.size[0]}×{im.size[1]}）")
    for name, lo, hi in (("最暗 25%", 0, 25), ("25–50%", 25, 50), ("50–75%", 50, 75), ("75–95%", 75, 95), ("最亮 5%", 95, 100)):
        m = (l >= np.percentile(l, lo)) & (l <= np.percentile(l, hi))
        print(f"  {name:8s} " + describe(a[m].mean(0)))
    print("  整体     " + describe(a.mean(0)))


def cmd_sample(path, points, r=3):
    im = load(path)
    for p in points:
        x, y = [float(v) for v in p.split(",")]
        if max(x, y) <= 1.0:
            x, y = x * im.size[0], y * im.size[1]
        x, y = int(x), int(y)
        a = np.asarray(im.crop((x - r, y - r, x + r + 1, y + r + 1)), float).reshape(-1, 3)
        print(f"  ({x},{y}) " + describe(a.mean(0)))


def seam_error(a):
    l = lum(a) / 255.0
    return float(np.abs(l[:, 0] - l[:, -1]).mean()), float(np.abs(l[0, :] - l[-1, :]).mean())


def cmd_seam(path):
    a = np.asarray(load(path), float)
    lr, tb = seam_error(a)
    # 图内相邻像素的平均差作基准：接缝处的差和它差不多，就看不出
    l = lum(a) / 255.0
    base = float(np.abs(np.diff(l, axis=1)).mean()), float(np.abs(np.diff(l, axis=0)).mean())
    for name, e, b in (("左右", lr, base[0]), ("上下", tb, base[1])):
        verdict = "看不出" if e < 0.03 else ("勉强" if e < 0.05 else "有明显接缝")
        print(f"  {name}接缝误差 {e:.3f}（图内相邻像素平均差 {b:.3f}）：{verdict}")


def cmd_tile(path, out, n=2):
    im = load(path)
    sheet = Image.new("RGB", (im.size[0] * n, im.size[1] * n))
    for i in range(n):
        for j in range(n):
            sheet.paste(im, (i * im.size[0], j * im.size[1]))
    if max(sheet.size) > 2048:
        sheet.thumbnail((2048, 2048), Image.LANCZOS)
    sheet.save(out)
    print(f"平铺 {n}×{n} → {out}")


def cmd_offset(path, out):
    im = Image.open(path)
    a = np.asarray(im)
    a = np.roll(a, (a.shape[0] // 2, a.shape[1] // 2), (0, 1))
    Image.fromarray(a, im.mode).save(out)
    print(f"错开半张（原来的边现在在正中的十字线上）→ {out}")


def blur_wrap(x, sigma):
    fy = np.fft.fftfreq(x.shape[0])[:, None]
    fx = np.fft.fftfreq(x.shape[1])[None, :]
    return np.real(np.fft.ifft2(np.fft.fft2(x) * np.exp(-2 * np.pi ** 2 * sigma ** 2 * (fx ** 2 + fy ** 2))))


def cmd_light(bc_path, h_path):
    """高度图只用来分出「凸起的块」和「缝」；然后看每块靠边的一圈：朝某个方向的边是不是普遍比背对它的边亮。
    没有光照的固有色各个方向的边一样亮；画进了光照就会一边亮一边暗。"""
    bc = load(bc_path)
    k = bc.size[0] / 1024.0
    h = np.asarray(load(h_path, "L").resize(bc.size, Image.LANCZOS), float) / 255.0
    l = blur_wrap(lum(np.asarray(bc, float)) / 255.0, 1.0 * k)
    solid = blur_wrap((blur_wrap(h, 2.0 * k) > (np.percentile(h, 15) + np.percentile(h, 85)) / 2).astype(float), 4.0 * k)
    gx = (np.roll(solid, -1, 1) - np.roll(solid, 1, 1)) * 0.5
    gy = (np.roll(solid, -1, 0) - np.roll(solid, 1, 0)) * 0.5
    mag = np.hypot(gx, gy)
    rim = (solid > 0.5) & (solid < 0.9) & (mag > 1e-3)  # 块内侧靠边的一圈
    if rim.mean() < 0.01:
        print("  高度图里分不出块和缝，判断不了")
        return
    # 边的外法线方向（指向缝）= -梯度方向；亮度对方向做一阶拟合：l ≈ m + a·nx + b·ny
    nx, ny, lv = -gx[rim] / mag[rim], -gy[rim] / mag[rim], l[rim]
    A = np.stack([np.ones_like(nx), nx, ny], 1)
    m, ca, cb = np.linalg.lstsq(A, lv, rcond=None)[0]
    amp = float(np.hypot(ca, cb) / max(m, 1e-4))  # 朝光的边比平均亮多少（比例）
    deg = float(np.degrees(np.arctan2(cb, ca))) % 360
    names = {0: "右", 45: "右下", 90: "下", 135: "左下", 180: "左", 225: "左上", 270: "上", 315: "右上"}
    side = names[min(names, key=lambda q: min(abs(q - deg), 360 - abs(q - deg)))]
    verdict = "没有方向性光照" if amp < 0.03 else ("有一点，留意" if amp < 0.07 else "画进了光照，出去光照的版本")
    print(f"  朝{side}的边比背对的边亮 {200 * amp:.0f}%：{verdict}")


def cmd_alpha(path):
    im = Image.open(path)
    if "A" not in im.getbands():
        print("  没有透明通道：不是透明背景")
        return
    al = np.asarray(im.getchannel("A"), float) / 255
    clear, solid = float((al < 0.02).mean()), float((al > 0.98).mean())
    soft = 1 - clear - solid
    border = np.concatenate([al[0], al[-1], al[:, 0], al[:, -1]])
    print(f"  完全透明 {100 * clear:.1f}%  不透明 {100 * solid:.1f}%  半透明 {100 * soft:.1f}%  四边不透明像素 {100 * (border > 0.5).mean():.1f}%")
    if clear < 0.05:
        print("  ⚠ 几乎没有透明像素：背景没抠掉")
    if soft > 0.15:
        print("  ⚠ 半透明像素偏多：可能有没抠干净的背景残影")
    if (border > 0.5).mean() > 0.2:
        print("  ⚠ 主体贴着画面边缘：可能被裁切，或背景没抠掉")


def main():
    a = sys.argv[1:]
    if not a or a[0] in ("-h", "--help"):
        print(__doc__)
        return
    c, r = a[0], a[1:]
    if c == "info":
        cmd_info(r[0])
    elif c == "crop":
        cmd_crop(r[0], r[1], r[2])
    elif c == "compare":
        cmd_compare(r[:-1], r[-1])
    elif c == "colors":
        cmd_colors(r[0], r[1] if len(r) > 1 else None)
    elif c == "sample":
        cmd_sample(r[0], r[1:])
    elif c == "seam":
        cmd_seam(r[0])
    elif c == "tile":
        cmd_tile(r[0], r[1], int(r[2]) if len(r) > 2 else 2)
    elif c == "offset":
        cmd_offset(r[0], r[1])
    elif c == "light":
        cmd_light(r[0], r[1])
    elif c == "alpha":
        cmd_alpha(r[0])
    else:
        raise SystemExit(f"不认识的命令：{c}\n{__doc__}")


if __name__ == "__main__":
    main()
