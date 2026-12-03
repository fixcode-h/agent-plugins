"""把生图出的「块 + 缝」贴图（砖、石板、瓷砖、木板）重建成高分辨率的干净贴图（默认 8K）。

为什么不直接放大：生图最大约 1254 像素，放大 6 倍只会更糊；而且生图的高度图带一层颗粒噪点，算法线时被放大，
表面就坑坑洼洼。这里只从生图里取「每块的位置和轮廓、每块的颜色、块面上的大起伏和缺口」，
其余在目标分辨率下重新生成：块面平滑、倒角清楚；缝里的填充（砂浆 / 水泥）用程序生成砂粒、小石子、气孔，
贴着块边做出弧面。

用法：
  python upres.py --bc <基础色> --height <高度图> --out-dir <目录> --name <名> [选项]

  --size 8192            输出边长
  --tile 1.0 --depth 0.025   一张贴图覆盖的米数、高度的真实深度（米）；法线强度由它们算出
  --bevel 0.006          倒角宽度（占贴图边长的比例）；越大边越圆
  --tilt 0.05 --offset 0.05  每块的倾斜、高低差（0–1 高度），风格化可以拉大
  --sculpt 0.6           保留生图高度图里块面大起伏和缺口的比例（0 = 完全平）
  --form-scale 10        保留生图高度图里多大尺度以内的形状（原图像素）：默认 10 只留凹坑缺口；瓦的拱形、整片的倾斜这类大形状要调大（约块宽的 1/3）
  --smooth 1.2           去掉生图高度图颗粒的模糊半径（原图像素），越大越平滑
  --surface 0.0015       块面细微起伏（目标分辨率下）的幅度，0 = 镜面般平
  --outline 1.8          块轮廓的平滑半径（原图像素）：越大轮廓越圆顺、小缺口和小孔越少
  --min-unit 0.6         宽度不到典型块宽这个比例的短块，和同一行隔壁的块合并（接缝处被截短的块排成一列会看出重复）；0 = 不合并
  --color '#A35E50'      块的平均固有色（不填就用生图的颜色）
  --unit-color-var 0.7   保留生图里块内颜色深浅变化的比例
  --unit-spread 1.0      块与块之间深浅、冷暖差别的倍数（1 = 照生图；打分「大形状」偏弱、每块颜色太接近时调大到 1.5–2.5）
  --edge-wear 0.05       块的棱角提亮（磨损掉色）
  --mortar-level 0.30    缝里填充的高度（0–1）
  --mortar-color '#C9BBA8'   填充的颜色；不填就取生图里缝的平均色
  --mortar-grain 1.0     砂粒、小石子、气孔的强度倍数
  --rough 0.70,0.93      块面、填充的粗糙度
  --ao 0.7               缝隙 AO 强度

输出：<名>_BC.png（sRGB）、<名>_H.png（16 位，白 = 高）、<名>_N.png（DirectX）、<名>_ORM.png，
以及 <名>_preview_1k.png（缩小总览）和 <名>_crop.png（中间一块 1:1 原尺寸，检查细节用）。
需要的内存约为边长² × 60 字节（8K 约 4 GB）。
"""
import sys
import time
from pathlib import Path

import numpy as np
from PIL import Image

T0 = time.time()


def log(msg):
    print(f"[{time.time() - T0:5.1f}s] {msg}", flush=True)


def blur(x, sigma):
    """环绕边界的高斯模糊（FFT，单精度）。"""
    if sigma <= 0:
        return x
    x = np.asarray(x, np.float32)
    fy = np.fft.fftfreq(x.shape[0]).astype(np.float32)[:, None]
    fx = np.fft.rfftfreq(x.shape[1]).astype(np.float32)[None, :]
    k = np.exp(np.float32(-2 * np.pi ** 2 * sigma ** 2) * (fx * fx + fy * fy))
    return np.fft.irfft2(np.fft.rfft2(x) * k, s=x.shape).astype(np.float32)


def smoothstep(a, b, x):
    t = np.clip((x - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


def upscale(a, size, mode=Image.BICUBIC, pad=8):
    """按环绕边界放大（先把四边各补 pad 像素的对边内容，放大后再裁掉），平铺接缝保持连续。"""
    n = a.shape[0]
    p = np.pad(a, pad, mode="wrap")
    k = size / n
    big = size + int(round(2 * pad * k))
    if a.dtype == np.int32:
        im = Image.fromarray(p.astype(np.int32), "I").resize((big, big), Image.NEAREST)
        out = np.asarray(im, np.int32)
    else:
        im = Image.fromarray(p.astype(np.float32), "F").resize((big, big), mode)
        out = np.asarray(im, np.float32)
    o = int(round(pad * k))
    return np.ascontiguousarray(out[o:o + size, o:o + size])


def noise(rng, size, sigma):
    n = blur(rng.standard_normal((size, size), dtype=np.float32), sigma)
    return n / (n.std() + 1e-8)


def srgb_to_lin(c):
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4).astype(np.float32)


def lin_to_srgb(c):
    c = np.clip(c, 0, 1)
    return np.where(c <= 0.0031308, c * 12.92, 1.055 * np.power(c, 1 / 2.4) - 0.055).astype(np.float32)


def hex_rgb(t):
    t = t.lstrip("#")
    return np.array([int(t[i:i + 2], 16) for i in (0, 2, 4)], np.float32) / 255.0


def label_units(mask):
    """连通区域编号（环绕边界）：每块一个号，缝是 -1。"""
    n = mask.shape[0]
    idx = np.arange(n * n, dtype=np.int32).reshape(n, n)
    big = np.int32(n * n + 1)
    lab = np.where(mask, idx, big)
    for _ in range(4 * n):
        m = lab
        for ax, sh in ((0, 1), (0, -1), (1, 1), (1, -1)):
            m = np.minimum(m, np.roll(lab, sh, ax))
        m = np.where(mask, m, big)
        if np.array_equal(m, lab):
            break
        lab = m
    uniq, inv = np.unique(lab, return_inverse=True)
    inv = inv.reshape(n, n).astype(np.int32)
    inv[lab == big] = -1
    return inv, int(inv.max()) + 1


def find_units(h_s, outline):
    """从（归一化的）源高度图认块：返回 块的软遮罩、每像素的块编号（缝 = -1）、块数。全部按环绕边界处理。"""
    hb = blur(h_s, 1.5)
    thr = (np.percentile(hb, 10) + np.percentile(hb, 90)) / 2
    raw = hb > thr
    raw = blur(raw.astype(np.float32), 2.0) > 0.65                    # 开运算：先收再放，去掉伸进缝里的细长突起
    raw = blur(raw.astype(np.float32), 2.0) > 0.35
    unit_soft_s = blur(raw.astype(np.float32), outline)            # 块的软遮罩：轮廓平滑，大的缺口保留，小孔填上
    core = unit_soft_s > 0.75                                      # 收紧一点再编号，保证相邻块分得开
    lab_s, count = label_units(core)
    for _ in range(16):  # 编号是在收紧的范围里做的：把它向外扩到整块（含边缘），否则边上会落到「无编号」
        grow = lab_s
        for ax, sh in ((0, 1), (0, -1), (1, 1), (1, -1)):
            grow = np.maximum(grow, np.roll(lab_s, sh, ax))
        lab_s = np.where((lab_s < 0) & (unit_soft_s > 0.2), grow, lab_s)
    return unit_soft_s, lab_s, count


def circ_span(cols, n):
    """一组列号（环绕）占的连续区间：返回 (起点, 长度)，起点可以在右边、跨过边界接到左边"""
    c = np.sort(np.unique(cols))
    gaps = np.diff(np.concatenate([c, [c[0] + n]]))
    k = int(np.argmax(gaps))
    start = int(c[(k + 1) % len(c)])
    return start, int(n - gaps[k] + 1)


def merge_short_units(h_s, bc_s, lab_s, count, min_unit, edge=3):
    """把太短的块和同一行相邻的块合成一块：填掉中间的竖缝，高度和颜色从两块里面向缝里线性过渡。

    生图的原图左右本来接不上，seamfix 裁切只有两个自由度，对不齐每一行的竖缝，接缝处总会留下被截短的块；
    这些短块在每张贴图的同一个位置排成一列，平铺后一眼看出重复。合并后接缝处是正常长度的块。
    返回 (h_s, bc_s, 合并了几块, 典型块宽)。"""
    n = h_s.shape[0]
    h_s, bc_s = h_s.copy(), bc_s.copy()
    spans = {}
    for u in range(count):
        ys, xs = np.nonzero(lab_s == u)
        if xs.size:
            spans[u] = (ys, xs, circ_span(xs, n)[1])
    widths = np.array([s[2] for s in spans.values()])
    typ = float(np.median(widths[widths < n * 0.9])) if widths.size else 0.0
    if typ <= 0:
        return h_s, bc_s, 0, typ
    reach = int(0.35 * typ)  # 竖缝最宽算到典型块宽的 35%，再远就不是「隔壁那块」
    h_ref = blur(h_s, 2.0)
    bc_ref = np.stack([blur(bc_s[..., c], 2.0) for c in range(3)], -1)
    done, merged = set(), 0
    for u in sorted(spans, key=lambda k: spans[k][2]):
        ys, xs, w = spans[u]
        if w >= min_unit * typ or u in done:
            continue
        votes = {}
        rows = {}
        for y in np.unique(ys):
            s0, ln = circ_span(xs[ys == y], n)
            for side, edge_x, step in (("r", s0 + ln - 1, 1), ("l", s0, -1)):
                for k in range(1, reach + 2):
                    v = lab_s[y, (edge_x + step * k) % n]
                    if v >= 0 and v != u:
                        votes[(side, v)] = votes.get((side, v), 0) + 1
                        rows.setdefault((side, v), []).append((y, edge_x, step, k))
                        break
        if not votes:
            continue
        # 选在最多行里挨着的那块；行数差不多时选更短的那块，合起来不至于太长
        best = max(votes, key=lambda key: (votes[key], -spans.get(key[1], (0, 0, n))[2]))
        cedge = max(edge, int(0.12 * typ))  # 颜色过渡带更宽：两块原来的颜色不同，窄了会在合成的块中间看出一条分界
        for y, edge_x, step, k in rows[best]:
            # 端点从模糊过的图里取：单个像素带着生图的颗粒，逐行取会在过渡区拉出横条纹
            for arr, ref, e in ((h_s, h_ref, edge), (bc_s, bc_ref, cedge)):
                a = (edge_x - step * e) % n            # 本块里面 e 像素处
                b = (edge_x + step * (k + e)) % n      # 隔壁块里面 e 像素处
                m = k + 2 * e
                t = np.arange(1, m, dtype=np.float32) / m
                xs_fill = (a + step * np.arange(1, m)) % n
                if arr.ndim == 3:
                    t = t[:, None]
                arr[y, xs_fill] = ref[y, a] * (1 - t) + ref[y, b] * t
        done.update((u, best[1]))
        merged += 1
    return h_s, bc_s, merged, typ


def options(argv):
    d = dict(bc=None, height=None, out_dir=None, name=None, size="8192", tile="1.0", depth="0.025", bevel="0.006",
             tilt="0.05", offset="0.05", sculpt="0.6", form_scale="10", smooth="1.2", surface="0.0015", unit_color_var="0.7", edge_wear="0.05",
             min_unit="0.6", unit_spread="1.0", color=None, mortar_level="0.30", mortar_color=None, mortar_grain="1.0", rough="0.70,0.93", ao="0.7", seed="11", outline="1.8")
    i = 0
    while i < len(argv):
        k = argv[i][2:].replace("-", "_")
        if k not in d:
            raise SystemExit(f"不认识的参数 {argv[i]}\n{__doc__}")
        d[k] = argv[i + 1]
        i += 2
    for k in ("bc", "height", "out_dir", "name"):
        if not d[k]:
            raise SystemExit(f"缺 --{k.replace('_', '-')}\n{__doc__}")
    return d


def main(argv):
    o = options(argv)
    M = int(o["size"])
    f = lambda k: float(o[k])
    rng = np.random.default_rng(int(o["seed"]))

    # ---------- 源图分析（生图的分辨率下） ----------
    src_h = Image.open(o["height"]).convert("L")
    N = src_h.size[0]
    bc_s = srgb_to_lin(np.asarray(Image.open(o["bc"]).convert("RGB").resize((N, N), Image.LANCZOS), np.float32) / 255)
    h_s = np.asarray(src_h, np.float32) / 255
    lo, hi = np.percentile(h_s, [1, 99])
    h_s = np.clip((h_s - lo) / max(hi - lo, 1e-4), 0, 1)
    unit_soft_s, lab_s, count = find_units(h_s, float(o["outline"]))
    if f("min_unit") > 0:
        h_s, bc_s, merged, typ = merge_short_units(h_s, bc_s, lab_s, count, f("min_unit"))
        if merged:
            unit_soft_s, lab_s, count = find_units(h_s, float(o["outline"]))
            log(f"合并了 {merged} 块短于典型块宽 {f('min_unit'):.0%}（{typ:.0f}px）的块")
    log(f"源图 {N}px：认出 {count} 块，缝占 {100 * (unit_soft_s < 0.5).mean():.0f}%")

    # 每块的颜色（线性平均）、中心（环绕平均）、随机高低和倾斜
    valid = lab_s >= 0
    L = lab_s[valid]
    area = np.bincount(L, minlength=count).astype(np.float32)
    mean_c = np.stack([np.bincount(L, bc_s[..., c][valid], count) for c in range(3)], 1) / area[:, None]
    yy, xx = np.mgrid[0:N, 0:N].astype(np.float32)
    ang_x, ang_y = xx * (2 * np.pi / N), yy * (2 * np.pi / N)
    cx = np.arctan2(np.bincount(L, np.sin(ang_x[valid]), count), np.bincount(L, np.cos(ang_x[valid]), count)) % (2 * np.pi) / (2 * np.pi)
    cy = np.arctan2(np.bincount(L, np.sin(ang_y[valid]), count), np.bincount(L, np.cos(ang_y[valid]), count)) % (2 * np.pi) / (2 * np.pi)
    w_px = np.sqrt(area / np.pi)  # 每块的大致半径（源图像素），倾斜按它归一
    mean_c, cx, cy, w_px = (np.asarray(a, np.float32) for a in (mean_c, cx, cy, w_px))
    if o["color"]:  # 把所有块的平均色拉到目标固有色，块与块之间的差别保留
        mean_c = mean_c * (srgb_to_lin(hex_rgb(o["color"])) / np.maximum((mean_c * area[:, None]).sum(0) / area.sum(), 1e-4))
    if f("unit_spread") != 1.0:  # 放大 / 缩小块与块之间的深浅、冷暖差别（对数空间里按比例），总的平均色不变
        avg = np.maximum((mean_c * area[:, None]).sum(0) / area.sum(), 1e-4)
        mean_c = avg * np.exp(np.log(np.maximum(mean_c, 1e-4) / avg) * f("unit_spread"))
        mean_c = mean_c * (avg / np.maximum((mean_c * area[:, None]).sum(0) / area.sum(), 1e-4))
    off = rng.uniform(-1, 1, count).astype(np.float32) * f("offset")
    tlx = rng.uniform(-1, 1, count).astype(np.float32) * f("tilt")
    tly = rng.uniform(-1, 1, count).astype(np.float32) * f("tilt") * 0.6

    # 块面的大起伏：去掉颗粒（smooth），再减去更大尺度的平均（只留凹坑、缺口、抹痕）
    detail_s = blur(h_s, f("smooth")) - blur(h_s, f("form_scale"))
    lim = 0.25 if f("form_scale") <= 10 else 0.5  # 保留大形状时幅度也大（瓦的拱形），上限跟着放宽
    detail_s = np.clip(detail_s, -lim, lim) * unit_soft_s
    # 块内颜色深浅：只在块内做归一化模糊，避免缝的颜色渗进来
    w = blur(unit_soft_s, 3.0) + 1e-4
    var_s = np.stack([blur(bc_s[..., c] * unit_soft_s, 3.0) / w for c in range(3)], -1)
    lab_fill = np.where(valid, lab_s, 0)
    var_s = np.where(valid[..., None], var_s / np.maximum(mean_c[lab_fill], 1e-4) - 1, 0)
    var_s = np.clip(var_s, -0.3, 0.3).astype(np.float32)
    mortar_px = (unit_soft_s < 0.2)
    mortar_src = bc_s[mortar_px].mean(0) if mortar_px.any() else np.array([0.55, 0.48, 0.40], np.float32)

    # ---------- 目标分辨率 ----------
    k = M / N
    unit = smoothstep(0.47, 0.53, upscale(unit_soft_s, M))  # 边缘清楚，只留一两个像素的抗锯齿
    lab = upscale(lab_s, M)
    lab_ok = lab >= 0
    lab0 = np.where(lab_ok, lab, 0)
    log(f"放大到 {M}px")

    # 倒角：块遮罩模糊后取内侧一段，做成圆润的斜坡
    bev = smoothstep(0.5, 0.97, blur(unit, f("bevel") * M)) * unit
    bev = 1 - (1 - bev) ** 2
    Y, X = np.ogrid[0:M, 0:M]
    dx = ((X / M - cx[lab0]) + 0.5) % 1.0 - 0.5
    dy = ((Y / M - cy[lab0]) + 0.5) % 1.0 - 0.5
    rad = (w_px[lab0] / N)
    plane = 0.80 + off[lab0] + (tlx[lab0] * dx + tly[lab0] * dy) / np.maximum(rad, 1e-3)
    del dx, dy
    plane = np.where(lab_ok, plane, 0.80).astype(np.float32)
    plane = blur(plane, 2.0 * k)  # 编号放大后的台阶抹掉
    surf = upscale(detail_s, M) * f("sculpt") + noise(rng, M, 0.002 * M) * f("surface")
    edge_lvl = f("mortar_level") + 0.08  # 倒角底部只降到略高于砂浆
    brick_h = (edge_lvl + (plane + surf - edge_lvl) * bev) * unit
    del plane, surf
    log("块面完成")

    # 缝里的填充：基准高度 + 贴着块边的弧面 + 大块起伏 + 砂粒 / 小石子 / 气孔
    g = f("mortar_grain")
    fillet = blur(unit, 0.004 * M)
    sand = noise(rng, M, 0.00016 * M)
    pebble_n = noise(rng, M, 0.0005 * M)
    pebbles = smoothstep(2.0, 2.8, pebble_n)
    pits = smoothstep(2.3, 3.0, -noise(rng, M, 0.0004 * M))
    lump = noise(rng, M, 0.003 * M)
    mortar_h = (f("mortar_level") + 0.06 * fillet + 0.015 * lump + g * (0.008 * sand + 0.025 * pebbles - 0.04 * pits)).astype(np.float32)
    height = np.maximum(brick_h, mortar_h)
    mfrac = np.clip((mortar_h - brick_h) / 0.004 + 0.5, 0, 1).astype(np.float32)
    del brick_h
    log("填充完成")

    # ---------- 基础色 ----------
    var8 = np.stack([upscale(var_s[..., c], M) for c in range(3)], -1)
    unit_col = np.where(lab_ok[..., None], mean_c[lab0], mean_c.mean(0)) * (1 + f("unit_color_var") * var8)
    del var8
    mott = noise(rng, M, 0.0015 * M)[..., None] * 0.025
    unit_col = unit_col * (1 + mott)
    wear = (1 - bev) * unit * f("edge_wear")
    grey = unit_col.mean(-1, keepdims=True)
    unit_col = unit_col + wear[..., None] * (0.6 * (1 - unit_col) + 0.4 * (grey - unit_col))
    del wear, grey, mott
    mc = srgb_to_lin(hex_rgb(o["mortar_color"])) if o["mortar_color"] else mortar_src
    mcol = mc * (1 + g * (0.09 * sand + 0.03 * lump))[..., None]
    mcol = mcol * (1 + g * 0.18 * pebbles * np.sign(pebble_n + 2.4))[..., None]  # 小石子略亮
    mcol = mcol * (1 - g * 0.45 * pits)[..., None]                               # 气孔深色
    mcol = mcol * (1 - 0.08 * smoothstep(0.4, 0.9, fillet))[..., None]           # 贴着砖边略脏
    bc = unit_col * (1 - mfrac[..., None]) + mcol * mfrac[..., None]
    del unit_col, mcol
    bc = lin_to_srgb(bc)
    log("基础色完成")

    # ---------- 粗糙度、AO、法线 ----------
    r_unit, r_mortar = [float(x) for x in o["rough"].split(",")]
    rough = (r_unit + 0.04 * lump - 0.05 * (1 - bev) * unit) * (1 - mfrac) + (r_mortar + 0.03 * sand) * mfrac
    del sand, pebbles, pits, lump, pebble_n, fillet
    hn = (height - height.min()) / max(float(height.max() - height.min()), 1e-6)
    occ = np.zeros_like(hn)
    for sigma, weight in ((0.003, 0.35), (0.01, 0.4), (0.027, 0.25)):
        occ += weight * np.clip((blur(hn, sigma * M) - hn) * 6.0, 0, 1)
    occ = np.clip(1 - f("ao") * occ, 0, 1)
    strength = f("depth") / f("tile") * M
    gx = (np.roll(hn, -1, 1) - np.roll(hn, 1, 1)) * (0.5 * strength)
    gy = (np.roll(hn, -1, 0) - np.roll(hn, 1, 0)) * (0.5 * strength)
    inv = 1 / np.sqrt(gx * gx + gy * gy + 1)
    nrm = np.stack([-gx * inv, -gy * inv, inv], -1) * 0.5 + 0.5  # DirectX：绿通道朝图像下方
    del gx, gy, inv
    log("粗糙度 / AO / 法线完成")

    # ---------- 写文件 ----------
    out = Path(o["out_dir"])
    out.mkdir(parents=True, exist_ok=True)
    nm = o["name"]
    to8 = lambda a: (np.clip(a, 0, 1) * 255 + 0.5).astype(np.uint8)
    Image.fromarray(to8(bc), "RGB").save(out / f"{nm}_BC.png", compress_level=3)
    Image.fromarray((np.clip(hn, 0, 1) * 65535 + 0.5).astype(np.uint16)).save(out / f"{nm}_H.png", compress_level=3)
    Image.fromarray(to8(nrm), "RGB").save(out / f"{nm}_N.png", compress_level=3)
    Image.fromarray(to8(np.stack([occ, rough, np.zeros_like(occ)], -1)), "RGB").save(out / f"{nm}_ORM.png", compress_level=3)
    Image.fromarray(to8(bc), "RGB").resize((1024, 1024), Image.LANCZOS).save(out / f"{nm}_preview_1k.png")
    c0 = M // 2 - 512
    crop = np.concatenate([to8(bc[c0:c0 + 1024, c0:c0 + 1024]), to8(nrm[c0:c0 + 1024, c0:c0 + 1024])], 1)
    Image.fromarray(crop, "RGB").save(out / f"{nm}_crop.png")
    l = bc.mean(-1)
    log(f"{nm}：{M}px，{count} 块，法线强度 {strength:.0f}，缝占 {100 * mfrac.mean():.0f}%，"
        f"基础色亮度 {int(np.percentile(l, 1) * 255)}–{int(np.percentile(l, 99) * 255)}；"
        f"接缝误差 左右 {np.abs(l[:, 0] - l[:, -1]).mean():.3f} 上下 {np.abs(l[0] - l[-1]).mean():.3f} → {out}")


if __name__ == "__main__":
    main(sys.argv[1:])
