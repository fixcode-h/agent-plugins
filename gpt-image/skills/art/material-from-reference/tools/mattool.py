"""照参考图做材质时用的贴图工具（只依赖 Pillow 和 numpy，Blender / UE 通用）。

  python mattool.py bake     --bc <基础色> --height <高度图> --out-dir <目录> --name <名> [选项]
        从基础色 + 高度图烘出整套贴图 <名>_BC / _H / _N / _ORM。选项：
        --size 1024           输出尺寸
        --tile 1.0 --depth 0.025   一张贴图覆盖的米数、高度图的真实深度（米）；法线强度由它们算出，和位移 / 视差一致
        --ao 0.7              缝隙 AO 强度
        --rough 0.78,0.95     最高处、最低处的粗糙度
        --color '#B47C73'     把凸起部分的平均色拉到这个固有色
        --edge-wear 0.12      棱角磨损：凸出的边角提亮、略去饱和（0 = 不做）
        --cavity 0.15         缝里积灰：凹处压暗（0 = 不做）。这两项是材质本身的颜色变化，不是光照
        --macro-normal 50     加强每块的整体朝向（0 = 不做）
  python mattool.py seamfix  <图> [<图> ...] --out-dir <目录>
        把不无缝的贴图修成无缝：找一个上下、左右都能接上的裁切范围，裁出来、把边缘过渡好，再拉回原尺寸。
        同一个材质的几张图（基础色、高度图）一起传，用同一个裁切范围，保证仍然对齐。
  python mattool.py score    <参考图> <渲染图> [--ref-box x0,y0,x1,y1] [--box x0,y0,x1,y1]
        给渲染图和参考图的相似程度打分：颜色、明暗对比、饱和度、大中小三级形状的强弱、重复单元的大小。每项给出差距和该改什么。
  python mattool.py colorfix <基础色> <参考图> <渲染图> <输出> [--ref-box ...] [--box ...]
        按「参考图 ÷ 当前渲染」的比例校正基础色，让下一次渲染的颜色靠近参考图。
  python mattool.py sheet    --dir <贴图目录> --name <名> <输出>
        把一套贴图（基础色、高度、法线、AO、粗糙度）拼成一张总览图。
区域（box）可以写像素，也可以写 0–1 的比例。
"""
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw


# ---------- 基础 ----------
def load(path, mode="RGB", size=None):
    im = Image.open(path).convert(mode)
    if size:
        im = im.resize(size, Image.LANCZOS)
    return np.asarray(im, np.float32) / 255.0


def save(arr, path, mode="RGB"):
    Image.fromarray((np.clip(arr, 0, 1) * 255 + 0.5).astype(np.uint8), mode).save(path)


def lum(a):
    return a[..., 0] * 0.299 + a[..., 1] * 0.587 + a[..., 2] * 0.114


def blur(x, sigma):
    """环绕边界的高斯模糊（FFT），平铺贴图的边缘保持连续。"""
    fy = np.fft.fftfreq(x.shape[0])[:, None]
    fx = np.fft.fftfreq(x.shape[1])[None, :]
    return np.real(np.fft.ifft2(np.fft.fft2(x) * np.exp(-2 * np.pi ** 2 * sigma ** 2 * (fx ** 2 + fy ** 2))))


def hex_rgb(text):
    t = text.lstrip("#")
    return np.array([int(t[i:i + 2], 16) for i in (0, 2, 4)], np.float32) / 255.0


def to_hex(c):
    return "#%02X%02X%02X" % tuple(int(round(float(v) * 255)) for v in np.clip(c, 0, 1))


def crop_box(a, text):
    if not text:
        return a
    v = [float(x) for x in text.split(",")]
    h, w = a.shape[:2]
    if max(v) <= 1.0:
        v = [v[0] * w, v[1] * h, v[2] * w, v[3] * h]
    x0, y0, x1, y1 = [int(round(x)) for x in v]
    return a[y0:y1, x0:x1]


def options(argv, flags):
    """把 --名 值 取出来，剩下的是位置参数。"""
    opt, rest, i = dict(flags), [], 0
    while i < len(argv):
        k = argv[i]
        if k.startswith("--") and k[2:].replace("-", "_") in opt:
            opt[k[2:].replace("-", "_")] = argv[i + 1]
            i += 2
        else:
            rest.append(k)
            i += 1
    return opt, rest


def normal_from(height, strength):
    dx = (np.roll(height, -1, 1) - np.roll(height, 1, 1)) * 0.5 * strength
    dy = (np.roll(height, -1, 0) - np.roll(height, 1, 0)) * 0.5 * strength
    n = np.stack([-dx, -dy, np.ones_like(height)], -1)  # DirectX 约定：绿通道朝图像下方
    return n / np.linalg.norm(n, axis=-1, keepdims=True)


# ---------- bake ----------
def cmd_bake(argv):
    o, _ = options(argv, dict(bc=None, height=None, out_dir=None, name=None, size="1024", tile="1.0", depth="0.025", ao="0.7",
                              rough="0.78,0.95", color=None, edge_wear="0", cavity="0", macro_normal="0"))
    for k in ("bc", "height", "out_dir", "name"):
        if not o[k]:
            raise SystemExit(f"缺 --{k.replace('_', '-')}\n{__doc__}")
    size = int(o["size"])
    k = size / 1024.0
    bc = load(o["bc"], "RGB", (size, size))
    h = load(o["height"], "L", (size, size))
    lo, hi = np.percentile(h, [0.5, 99.5])
    h = np.clip((h - lo) / max(hi - lo, 1e-4), 0, 1)

    if o["color"]:
        target = hex_rgb(o["color"])
        face = h > 0.5
        bc = np.clip((bc ** 2.2) * (target ** 2.2 / np.maximum((bc[face] ** 2.2).mean(0), 1e-4)), 0, 1) ** (1 / 2.2)

    # 曲率：比周围高的是棱角（正），比周围低的是凹处（负）
    curv = (h - blur(h, 4.0 * k)) * 6.0
    wear, cav = float(o["edge_wear"]), float(o["cavity"])
    if wear > 0:
        edge = np.clip(curv, 0, 1)[..., None]
        grey = lum(bc)[..., None]
        bc = bc + edge * wear * (0.55 * (1 - bc) + 0.45 * (grey - bc))  # 提亮并略去饱和
    if cav > 0:
        bc = bc * (1 - cav * np.clip(-curv, 0, 1)[..., None])
    bc = np.clip(bc, 0, 1)

    strength = float(o["depth"]) / float(o["tile"]) * size
    n = normal_from(h, strength)
    mac = float(o["macro_normal"])
    if mac > 0:
        mn = normal_from(blur(np.maximum(h, 0.45), 9.0 * k), mac * k)
        slope = n[..., :2] / n[..., 2:] + mn[..., :2] / mn[..., 2:]
        n = np.concatenate([slope, np.ones_like(h)[..., None]], -1)
        n /= np.linalg.norm(n, axis=-1, keepdims=True)

    occ = np.zeros_like(h)
    for sigma, weight in ((3, 0.35), (10, 0.4), (28, 0.25)):
        occ += weight * np.clip((blur(h, sigma * k) - h) * 6.0, 0, 1)
    occ = np.clip(1.0 - float(o["ao"]) * occ, 0, 1)
    r_hi, r_lo = [float(x) for x in o["rough"].split(",")]
    rough = r_lo + (r_hi - r_lo) * h

    out = Path(o["out_dir"])
    out.mkdir(parents=True, exist_ok=True)
    save(bc, out / f"{o['name']}_BC.png")
    save(h, out / f"{o['name']}_H.png", "L")
    save(n * 0.5 + 0.5, out / f"{o['name']}_N.png")
    save(np.stack([occ, rough, np.zeros_like(h)], -1), out / f"{o['name']}_ORM.png")
    l = lum(bc)
    print(f"{o['name']}：{size}px，法线强度 {strength:.1f}，凸起处平均色 {to_hex(bc[h > 0.5].mean(0))}，"
          f"基础色亮度范围 {int(np.percentile(l, 1) * 255)}–{int(np.percentile(l, 99) * 255)}（非金属应在 30–240 内）")
    print(f"  接缝误差 基础色 左右 {np.abs(l[:, 0] - l[:, -1]).mean():.3f} 上下 {np.abs(l[0] - l[-1]).mean():.3f}"
          f"；高度 左右 {np.abs(h[:, 0] - h[:, -1]).mean():.3f} 上下 {np.abs(h[0] - h[-1]).mean():.3f}（超过 0.05 先 seamfix）")


# ---------- seamfix ----------
def best_period(g, lo_frac=0.86, depth=4):
    """沿第 0 维找裁切 [y0, y0+h)：让第 y0+h 行起的内容和第 y0 行起的内容最像（接得上）。返回 (y0, h, 误差)。"""
    n = g.shape[0]
    best = (1e9, 0, n)
    for h in range(int(n * lo_frac), n - depth):
        for y0 in range(0, n - h - depth + 1):
            c = float(np.abs(g[y0:y0 + depth] - g[y0 + h:y0 + h + depth]).mean())
            if c < best[0]:
                best = (c, y0, h)
    return best[1], best[2], best[0]


def crop_blend(a, y0, h, band):
    """裁出 [y0, y0+h)，把末尾 band 行渐变到「开头之前」的内容，使末尾接回开头。"""
    out = a[y0:y0 + h].copy()
    band = min(band, y0)
    for k in range(band):
        w = (k + 1) / (band + 1)
        out[h - band + k] = out[h - band + k] * (1 - w) + a[y0 - band + k] * w
    return out


def cmd_seamfix(argv):
    o, paths = options(argv, dict(out_dir=None, band="10"))
    if not paths or not o["out_dir"]:
        raise SystemExit(f"用法：seamfix <图> [<图> ...] --out-dir <目录>")
    first = Image.open(paths[0])
    size = first.size
    imgs = [load(p, "RGB", size) for p in paths]
    small = 256
    guide = np.mean([np.asarray(Image.fromarray((lum(a) * 255).astype(np.uint8)).resize((small, small), Image.BILINEAR), np.float32) / 255
                     for a in imgs], 0)
    before = [(float(np.abs(lum(a)[:, 0] - lum(a)[:, -1]).mean()), float(np.abs(lum(a)[0] - lum(a)[-1]).mean())) for a in imgs]
    y0, hh, _ = best_period(guide)
    x0, ww, _ = best_period(guide.T)
    sy, sx = size[1] / small, size[0] / small
    Y0, H, X0, W = int(round(y0 * sy)), int(round(hh * sy)), int(round(x0 * sx)), int(round(ww * sx))
    band = int(o["band"])
    out = Path(o["out_dir"])
    out.mkdir(parents=True, exist_ok=True)
    print(f"裁切范围：上下 [{Y0}, {Y0 + H})（保留 {100 * H / size[1]:.0f}%），左右 [{X0}, {X0 + W})（保留 {100 * W / size[0]:.0f}%），再拉回 {size[0]}×{size[1]}")
    for p, a, b in zip(paths, imgs, before):
        r = crop_blend(a, Y0, H, band)
        r = np.swapaxes(crop_blend(np.swapaxes(r, 0, 1), X0, W, band), 0, 1)
        im = Image.fromarray((np.clip(r, 0, 1) * 255 + 0.5).astype(np.uint8), "RGB").resize(size, Image.LANCZOS)
        if Image.open(p).mode == "L":
            im = im.convert("L")
        dst = out / Path(p).name
        im.save(dst)
        l = lum(np.asarray(im.convert("RGB"), np.float32) / 255)
        print(f"  {Path(p).name}：接缝误差 左右 {b[0]:.3f} → {np.abs(l[:, 0] - l[:, -1]).mean():.3f}，上下 {b[1]:.3f} → {np.abs(l[0] - l[-1]).mean():.3f}  → {dst}")
    print("修完用平铺图看一眼接缝处有没有重影；裁掉超过 10% 时单元会被拉伸一点，平铺尺寸按保留比例调整。")


# ---------- score ----------
def to_lab(rgb):
    c = np.where(rgb > 0.04045, ((rgb + 0.055) / 1.055) ** 2.4, rgb / 12.92)
    m = np.array([[0.4124, 0.3576, 0.1805], [0.2126, 0.7152, 0.0722], [0.0193, 0.1192, 0.9505]])
    xyz = c @ m.T / np.array([0.9505, 1.0, 1.089])
    f = np.where(xyz > 0.008856, np.cbrt(xyz), 7.787 * xyz + 16 / 116)
    return np.stack([116 * f[..., 1] - 16, 500 * (f[..., 0] - f[..., 1]), 200 * (f[..., 1] - f[..., 2])], -1)


BANDS = (("最暗 25%", 0, 25), ("25–50%", 25, 50), ("50–75%", 50, 75), ("75–95%", 75, 95), ("最亮 5%", 95, 100))


def band_colors(a):
    flat = a.reshape(-1, 3)
    l = lum(flat)
    return [flat[(l >= np.percentile(l, lo)) & (l <= np.percentile(l, hi))].mean(0) for _, lo, hi in BANDS]


def fit(a, side=384):
    """统一到同样的大小再比形状：短边缩到 side，取中间的正方形。"""
    h, w = a.shape[:2]
    s = side / min(h, w)
    im = Image.fromarray((a * 255).astype(np.uint8)).resize((max(side, round(w * s)), max(side, round(h * s))), Image.LANCZOS)
    b = np.asarray(im, np.float32) / 255
    y, x = (b.shape[0] - side) // 2, (b.shape[1] - side) // 2
    return b[y:y + side, x:x + side]


def gauss(x, sigma):
    r = int(sigma * 3) + 1
    k = np.exp(-0.5 * (np.arange(-r, r + 1) / sigma) ** 2)
    k /= k.sum()
    x = np.apply_along_axis(lambda v: np.convolve(np.pad(v, r, mode="reflect"), k, "valid"), 0, x)
    return np.apply_along_axis(lambda v: np.convolve(np.pad(v, r, mode="reflect"), k, "valid"), 1, x)


def shape_energy(a):
    l = to_lab(a)[..., 0] / 100.0
    levels = [l, gauss(l, 1.5), gauss(l, 5.0), gauss(l, 16.0), gauss(l, 48.0)]
    return [float((levels[i] - levels[i + 1]).std()) for i in (0, 1, 2, 3)]  # 细节、小、中、大


def unit_rows(a):
    """竖直方向上重复单元的个数（砖的行数）：行平均亮度的自相关找周期。"""
    l = lum(a)
    prof = np.abs(np.diff(gauss(l, 1.0), axis=0)).mean(1)
    prof = prof - prof.mean()
    ac = np.correlate(prof, prof, "full")[len(prof) - 1:]
    ac /= ac[0] + 1e-8
    lo = max(4, len(prof) // 60)
    peaks = [i for i in range(lo, len(prof) // 2) if ac[i] > ac[i - 1] and ac[i] >= ac[i + 1] and ac[i] > 0.15]
    return (len(prof) / peaks[0], float(ac[peaks[0]])) if peaks else (0.0, 0.0)


def cmd_score(argv):
    o, paths = options(argv, dict(ref_box=None, box=None))
    if len(paths) != 2:
        raise SystemExit("用法：score <参考图> <渲染图> [--ref-box ...] [--box ...]")
    if not (o["ref_box"] and o["box"]):
        print("⚠ 没有同时给 --ref-box 和 --box：整张图一起比会把背景、地面算进去，分数不可信。两边都框在材质上再比。")
    ref, cur = fit(crop_box(load(paths[0]), o["ref_box"])), fit(crop_box(load(paths[1]), o["box"]))
    rows, penalty = [], 0.0

    rc, cc = band_colors(ref), band_colors(cur)
    des = []
    print("颜色（按亮度分档，ΔE 小于 3 基本看不出，大于 8 一眼能看出）：")
    for (name, _, _), r, c in zip(BANDS, rc, cc):
        lr, lc = to_lab(r), to_lab(c)
        de = float(np.linalg.norm(lr - lc))
        des.append(de)
        hint = []
        if abs(lc[0] - lr[0]) > 4:
            hint.append("偏亮" if lc[0] > lr[0] else "偏暗")
        if abs(lc[1] - lr[1]) > 3:
            hint.append("偏红" if lc[1] > lr[1] else "偏绿（红不够）")
        if abs(lc[2] - lr[2]) > 3:
            hint.append("偏黄" if lc[2] > lr[2] else "偏蓝")
        print(f"  {name:8s} 参考 {to_hex(r)}  当前 {to_hex(c)}  ΔE {de:4.1f}  {'、'.join(hint) or '一致'}")
    color_score = max(0.0, 100 - 4 * float(np.mean(des)))

    lab_r, lab_c = to_lab(ref), to_lab(cur)
    con_r, con_c = float(lab_r[..., 0].std()), float(lab_c[..., 0].std())
    chr_r, chr_c = float(np.hypot(lab_r[..., 1], lab_r[..., 2]).mean()), float(np.hypot(lab_c[..., 1], lab_c[..., 2]).mean())
    print("整体：")
    say = lambda ratio, more, less: "一致" if 0.85 <= ratio <= 1.18 else (more if ratio > 1 else less)
    print(f"  明暗对比  参考 {con_r:5.1f}  当前 {con_c:5.1f}  {con_c / con_r:4.2f} 倍  {say(con_c / con_r, '对比太强：降低法线 / 位移深度、AO，或把光调柔', '对比太弱：加深度、AO，或把光调硬、压低环境光')}")
    print(f"  饱和度    参考 {chr_r:5.1f}  当前 {chr_c:5.1f}  {chr_c / chr_r:4.2f} 倍  {say(chr_c / chr_r, '太艳：降饱和度或固有色', '太灰：升饱和度或固有色')}")
    tone_score = max(0.0, 100 - 120 * abs(np.log(con_c / con_r)) - 80 * abs(np.log(chr_c / chr_r)))

    er, ec = shape_energy(ref), shape_energy(cur)
    names = ("细节（颗粒、噪点）", "小形状（裂纹、倒角）", "中形状（单元的轮廓、缝）", "大形状（整体明暗、成片变化）")
    tips = (("颗粒太多太锐：减细节或加粗糙度", "太光滑：缺表面颗粒"), ("边缘和裂纹太重", "倒角 / 裂纹 / 磨损不够，面太平"),
            ("缝和轮廓太强：缝太深或太黑", "单元之间区分不出来：缝太浅，或每块高低、颜色差别不够"), ("大块明暗过重", "缺大尺度变化：每块颜色差别、成片深浅不够"))
    print("形状（各个尺度上明暗起伏的强弱，相对参考图）：")
    shape_pen = 0.0
    for nm, r, c, (more, less) in zip(names, er, ec, tips):
        ratio = c / max(r, 1e-5)
        shape_pen += abs(np.log(ratio))
        print(f"  {nm:14s} {ratio:4.2f} 倍  {say(ratio, more, less)}")
    shape_score = max(0.0, 100 - 45 * shape_pen)

    (ur, qr), (uc, qc) = unit_rows(ref), unit_rows(cur)
    if ur and uc:
        ratio = uc / ur
        print(f"重复单元：参考约 {ur:.1f} 行，当前约 {uc:.1f} 行  {'一致' if 0.9 <= ratio <= 1.1 else ('单元太小：把平铺尺寸调大 %.2f 倍' % ratio if ratio > 1 else '单元太大：把平铺尺寸调小到 %.2f 倍' % ratio)}")
        scale_score = max(0.0, 100 - 150 * abs(np.log(ratio)))
    else:
        print("重复单元：量不出明显的行周期（不是成排的结构，或画面里行数太少），这一项不计")
        scale_score = None

    parts = [("颜色", color_score, 0.4), ("明暗与饱和", tone_score, 0.2), ("形状", shape_score, 0.25)] + ([("单元大小", scale_score, 0.15)] if scale_score is not None else [])
    total = sum(s * w for _, s, w in parts) / sum(w for _, _, w in parts)
    print("得分：" + "，".join(f"{n} {s:.0f}" for n, s, _ in parts) + f"  → 总分 {total:.0f} / 100")
    print("参考图比渲染图糊（截图、压缩过）时，「细节」一项会偏高，属于正常，不用为它减细节。")
    print("先改分最低的那一项；单元大小不一致时先改它，其余各项才比得准。分数只说明统计上像不像，最后仍要看并排图。")


# ---------- colorfix ----------
def cmd_colorfix(argv):
    o, paths = options(argv, dict(ref_box=None, box=None))
    if len(paths) != 4:
        raise SystemExit("用法：colorfix <基础色> <参考图> <渲染图> <输出> [--ref-box ...] [--box ...]")
    bc = load(paths[0])
    ref, cur = crop_box(load(paths[1]), o["ref_box"]), crop_box(load(paths[2]), o["box"])

    def mid(a):  # 受光的面：亮度 40–90% 的部分，避开缝和高光
        flat = a.reshape(-1, 3)
        l = lum(flat)
        m = (l >= np.percentile(l, 40)) & (l <= np.percentile(l, 90))
        return (flat[m] ** 2.2).mean(0)

    gain = np.clip(mid(ref) / np.maximum(mid(cur), 1e-4), 0.5, 2.0)
    out = np.clip((bc ** 2.2) * gain, 0, 1) ** (1 / 2.2)
    save(out, paths[3])
    print(f"线性增益 R {gain[0]:.2f}  G {gain[1]:.2f}  B {gain[2]:.2f}；基础色平均 {to_hex(bc.reshape(-1, 3).mean(0))} → {to_hex(out.reshape(-1, 3).mean(0))} → {paths[3]}")
    print("重新渲染后再 score 一次；通常两三轮收敛。增益被限制在 0.5–2 倍，碰到上限说明问题在光照或曝光，不在固有色。")


# ---------- sheet ----------
def cmd_sheet(argv):
    o, paths = options(argv, dict(dir=None, name=None))
    if not o["dir"] or not o["name"] or len(paths) != 1:
        raise SystemExit("用法：sheet --dir <贴图目录> --name <名> <输出>")
    cell = 512
    tiles = []

    def add(label, arr):
        im = Image.fromarray((np.clip(arr, 0, 1) * 255).astype(np.uint8)).convert("RGB").resize((cell, cell), Image.LANCZOS)
        ImageDraw.Draw(im).rectangle((0, 0, 8 + 7 * len(label), 16), fill=(0, 0, 0))
        ImageDraw.Draw(im).text((4, 2), label, fill=(255, 255, 255))
        tiles.append(im)

    d = Path(o["dir"])
    for suffix, label in (("BC", "BaseColor"), ("H", "Height"), ("N", "Normal")):
        p = d / f"{o['name']}_{suffix}.png"
        if p.exists():
            add(label, load(p))
    p = d / f"{o['name']}_ORM.png"
    if p.exists():
        orm = load(p)
        add("AO", np.repeat(orm[..., :1], 3, -1))
        add("Roughness", np.repeat(orm[..., 1:2], 3, -1))
    if not tiles:
        raise SystemExit(f"{d} 里没有 {o['name']}_* 贴图")
    sheet = Image.new("RGB", (cell * len(tiles), cell))
    for i, t in enumerate(tiles):
        sheet.paste(t, (i * cell, 0))
    sheet.save(paths[0])
    print(f"{len(tiles)} 张贴图的总览 → {paths[0]}")


def main():
    a = sys.argv[1:]
    cmds = {"bake": cmd_bake, "seamfix": cmd_seamfix, "score": cmd_score, "colorfix": cmd_colorfix, "sheet": cmd_sheet}
    if not a or a[0] not in cmds:
        print(__doc__)
        return
    cmds[a[0]](a[1:])


if __name__ == "__main__":
    main()
