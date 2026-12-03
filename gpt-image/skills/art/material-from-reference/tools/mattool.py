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
        --band 10             接缝处的过渡宽度（像素）
        --structure 0.5       块状材料（传了灰度高度图时）：罚「接缝处被截短的块」的权重，0 = 只按像素找
        --min-unit 0.9        接缝处的块短于典型块长这个比例就开始罚
        已经接得上的方向不裁。错缝的砖只靠裁切对不齐每行的竖缝，修不好时见 texture-maps.md「检查」（错开半张让 GPT 修）。
  python mattool.py delight  <基础色> <高度图> --out <输出> [--strength auto] [--scales 1,3,8,20]
        去掉基础色里画进去的方向性光照（亮边、暗边、坑里一边亮一边暗）：用对齐的高度图各尺度的坡度拟合亮度里和方向有关的部分，
        按比例除掉。色斑、笔触、块与块的颜色差别、缝里的积灰都保留，色相不变。前后用 imgtool light 同一把尺子报告残留。
        强度默认 auto：试 0.3–1.6，取残留最小的（不同材质最合适的值不同，石砖 1.0、盖瓦 0.7）。
  python mattool.py unitsize <参考图> <渲染图> --ref cx,直径,y0,y1 --render cx,直径,y0,y1
        按物体直径分别量横、纵两个方向的重复单元，给出 TileSize / TileAspect 该乘的系数（人眼数单元容易差 1.3 倍）。
  python mattool.py regap    <基础色> <高度图> --out-dir <目录> [--gap 0.4] [--axis x|y]
        按列（或行）对齐的块，把缝宽调到「缝宽 / 块宽 = gap」：块以中心为轴收窄，缝里用原来缝里的东西补。
        精确比例 GPT 不太听时用；覆盖层（苔藓）长在缝里，缝宽决定覆盖层的面积。
  python mattool.py seamcheck <基础色> [<高度图>] [--out 错开半张.png]
        块状材料的接缝体检：接缝上有没有两半颜色 / 纹理对不上的块、又薄又碎的半行 / 半列（图的问题，要让 GPT 修），
        或只是被截短的块（upres 重建时会合并）。最后给出结论。seamfix 之后、upres 之前跑。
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
def unit_mask(imgs):
    """「块 + 缝」材质的块遮罩（True = 块）：取传入图里的高度图（灰度、白 = 高），按亮暗两档的中点分开。
    没有灰度图时返回 None（只按像素找裁切）。"""
    for a in imgs:
        if np.abs(a - a.mean(-1, keepdims=True)).max() < 0.02:
            h = blur(lum(a), 1.5)
            thr = (np.percentile(h, 10) + np.percentile(h, 90)) / 2
            return h > thr
    return None


def runs(mask):
    """沿第 0 维的连续块长度：down[y] = 从 y 往下（含 y）连续是块的格数，up[y] = 到 y 为止往上连续是块的格数。"""
    n = mask.shape[0]
    down = np.zeros(mask.shape, np.int32)
    up = np.zeros(mask.shape, np.int32)
    for y in range(n - 1, -1, -1):
        down[y] = np.where(mask[y], (down[y + 1] if y + 1 < n else 0) + 1, 0)
    for y in range(n):
        up[y] = np.where(mask[y], (up[y - 1] if y > 0 else 0) + 1, 0)
    return down, up


def typical_unit(mask):
    """沿第 0 维、不贴图边的完整块长度的中位数"""
    n = mask.shape[0]
    down, _ = runs(mask)
    starts = mask.copy()
    starts[1:] &= ~mask[:-1]
    starts[0] = False                                  # 从图边开始的是半截
    ys = np.nonzero(starts)[0]
    lens = down[starts]
    lens = lens[(ys + lens < n) & (lens > 2)]          # 一直延伸到图边的也是半截
    return float(np.median(lens)) if lens.size else 0.0


def best_period(g, mask=None, structure=0.5, min_unit=0.9, lo_frac=0.86, depth=4):
    """沿第 0 维找裁切 [y0, y0+h)：让第 y0+h 行起的内容和第 y0 行起的内容最像（接得上）。返回 (y0, h, 误差, 最短拼接块比例)。
    给了块遮罩时，另外罚「跨接缝拼起来的块太短」：只按像素找，常在两块砖中间下刀（砖面都是灰的，看起来也接得上），
    两边的半截拼回来只剩一小块，平铺后接缝处每行一块方砖，排成一列，一眼看出重复。"""
    n = g.shape[0]
    best = (1e9, 0, n, 1.0)
    if mask is not None:
        down, up = runs(mask)
        typ = typical_unit(mask)
        need = min_unit * typ
    for h in range(int(n * lo_frac), n - depth):
        for y0 in range(0, n - h - depth + 1):
            c = float(np.abs(g[y0:y0 + depth] - g[y0 + h:y0 + h + depth]).mean())
            short = 1.0
            if mask is not None and need > 0:
                # 裁切后第 y0+h-1 行接在第 y0 行前面。贴着接缝的块：两边都是块时拼成一块（上半截 + 下半截）；
                # 只有一边是块时，那一边的块被裁切边截在接缝上，长度量到接缝为止（裁在缝上照样会留下被截短的块）
                end, start = mask[y0 + h - 1], mask[y0]
                up_end, down_start = np.minimum(up[y0 + h - 1], h), np.minimum(down[y0], h)
                length = np.where(end & start, up_end + down_start, np.where(end, up_end, down_start))
                touch = (end | start) & (length < h)  # 整列都是块（没有缝）的不算
                deficit = np.where(touch, np.clip((need - length) / need, 0, 1), 0)
                c += structure * float(deficit.mean())
                short = float((length[touch] / typ).min()) if touch.any() else 1.0
            if c < best[0]:
                best = (c, y0, h, short)
    return best[1], best[2], best[0], best[3]


def crop_blend(a, y0, h, band):
    """裁出 [y0, y0+h)，把末尾 band 行渐变到「开头之前」的内容，使末尾接回开头。"""
    out = a[y0:y0 + h].copy()
    band = min(band, y0)
    for k in range(band):
        w = (k + 1) / (band + 1)
        out[h - band + k] = out[h - band + k] * (1 - w) + a[y0 - band + k] * w
    return out


def cmd_seamfix(argv):
    o, paths = options(argv, dict(out_dir=None, band="10", structure="0.5", min_unit="0.9"))
    if not paths or not o["out_dir"]:
        raise SystemExit(f"用法：seamfix <图> [<图> ...] --out-dir <目录>")
    first = Image.open(paths[0])
    size = first.size
    imgs = [load(p, "RGB", size) for p in paths]
    small = 256
    guide = np.mean([np.asarray(Image.fromarray((lum(a) * 255).astype(np.uint8)).resize((small, small), Image.BILINEAR), np.float32) / 255
                     for a in imgs], 0)
    before = [(float(np.abs(lum(a)[:, 0] - lum(a)[:, -1]).mean()), float(np.abs(lum(a)[0] - lum(a)[-1]).mean())) for a in imgs]
    small_imgs = [np.asarray(Image.fromarray((np.clip(a, 0, 1) * 255).astype(np.uint8)).resize((small, small), Image.BILINEAR), np.float32) / 255
                  for a in imgs]
    mask = unit_mask(small_imgs)
    st = float(o["structure"])
    if mask is None:
        print("没有灰度高度图：只按像素找裁切（「块 + 缝」材质请把高度图一起传，避免接缝处拼出短块）")
    mu = float(o["min_unit"])
    y0, hh, _, short_y = best_period(guide, mask, st, mu)
    x0, ww, _, short_x = best_period(guide.T, None if mask is None else mask.T, st, mu)

    # 接缝上的块好不好由 seamcheck 判断（它在更高分辨率下看，去掉了拐角毛刺）；这里只负责找裁切
    print("修完跑 seamcheck <基础色> <高度图>：两半对不上是图的问题（错开半张让 GPT 修）；碎条先看 seamfix 能不能裁掉；只有短块时 upres.py 会合并")
    sy, sx = size[1] / small, size[0] / small
    Y0, H, X0, W = int(round(y0 * sy)), int(round(hh * sy)), int(round(x0 * sx)), int(round(ww * sx))
    band = int(o["band"])
    out = Path(o["out_dir"])
    out.mkdir(parents=True, exist_ok=True)

    def make(a, ycut, xcut):
        r = crop_blend(a, Y0, H, band) if ycut else a
        r = np.swapaxes(crop_blend(np.swapaxes(r, 0, 1), X0, W, band), 0, 1) if xcut else r
        return np.asarray(Image.fromarray((np.clip(r, 0, 1) * 255 + 0.5).astype(np.uint8), "RGB").resize(size, Image.LANCZOS), np.float32) / 255

    def seam_ratio(r, axis):
        """接缝处的差 ÷ 图内正常的相邻差（和最终报告、imgtool seam 是同一个量）"""
        l = lum(r) if axis == 0 else lum(r).T
        return float(np.abs(l[0] - l[-1]).mean()) / max(float(np.abs(np.diff(l, axis=0)).mean()), 1e-6)

    # 每个方向「裁」和「不裁」都在原尺寸上实际做出来，按最终验收的接缝误差选：
    # 用一个阈值判断要不要裁，在不同纹理上总有一边错（石砖左右被硬裁变差、苔藓左右该裁没裁，都实测过）
    def worst(ycut, xcut, axis):
        return max(seam_ratio(make(a, ycut, xcut), axis) for a in imgs)

    ycut = worst(True, False, 0) < worst(False, False, 0) * 0.9
    xcut = worst(False, True, 1) < worst(False, False, 1) * 0.9
    if not ycut:
        print("上下：不裁更好（原图已经接得上，或裁了也不改善）")
    if not xcut:
        print("左右：不裁更好（原图已经接得上，或裁了也不改善）")
    if not ycut:
        Y0, H = 0, size[1]
    if not xcut:
        X0, W = 0, size[0]
    print(f"裁切范围：上下 [{Y0}, {Y0 + H})（保留 {100 * H / size[1]:.0f}%），左右 [{X0}, {X0 + W})（保留 {100 * W / size[0]:.0f}%），再拉回 {size[0]}×{size[1]}")
    if abs(W / size[0] - H / size[1]) > 0.03:
        print(f"  两个方向裁得不一样多，拉回正方形后单元被拉伸了：UE 实例的 TileAspect 填 {(W / size[0]) / (H / size[1]):.3f}（TileSize 仍按纵向算）")
    for p, a, b in zip(paths, imgs, before):
        im = Image.fromarray((np.clip(make(a, ycut, xcut), 0, 1) * 255 + 0.5).astype(np.uint8), "RGB")
        if Image.open(p).mode == "L":
            im = im.convert("L")
        dst = out / Path(p).name
        im.save(dst)
        l = lum(np.asarray(im.convert("RGB"), np.float32) / 255)
        print(f"  {Path(p).name}：接缝误差 左右 {b[0]:.3f} → {np.abs(l[:, 0] - l[:, -1]).mean():.3f}，上下 {b[1]:.3f} → {np.abs(l[0] - l[-1]).mean():.3f}  → {dst}")
    print("修完用平铺图看一眼接缝处有没有重影；裁掉超过 10% 时单元会被拉伸一点，平铺尺寸按保留比例调整。")


# ---------- seamcheck ----------
def groups(flags):
    """连续为 True 的段：[(起, 止)]（止不含）"""
    out, start = [], None
    for i, f in enumerate(list(flags) + [False]):
        if f and start is None:
            start = i
        elif not f and start is not None:
            out.append((start, i))
            start = None
    return out


def seam_axis(lab, mask, band):
    """检查竖向接缝（第 0 列接最后一列）。lab：Lab 颜色；mask：块遮罩。返回 (对不上的块, 截短的块, 碎条, 基线 ΔE)。"""
    n = mask.shape[1]

    def mismatch(cl, cr):
        """一条竖线两侧 band 宽的带子，按跨线的块分段比颜色。cl / cr：线左边一列、右边一列的列号（环绕）"""
        # 只看两侧整条带子都在块里的行：竖缝贴着接缝时带子会伸进砂浆，平均色被拉偏，误报成「对不上」
        lcols = [(cl - k) % n for k in range(band)]
        rcols = [(cr + k) % n for k in range(band)]
        cross = mask[:, lcols].all(1) & mask[:, rcols].all(1)
        res = []
        for y0, y1 in groups(cross):
            if y1 - y0 < 3:
                continue
            left = lab[y0:y1, lcols].reshape(-1, 3).mean(0)
            right = lab[y0:y1, rcols].reshape(-1, 3).mean(0)
            res.append((y0, y1, float(np.sqrt(((left - right) ** 2).sum()))))
        return res

    base = [d for c in range(n // 16, n, n // 16) for _, _, d in mismatch(c - 1, c)]
    base_de = float(np.median(base)) if base else 0.0
    bad = [r for r in mismatch(n - 1, 0) if r[2] > max(3.0, 3.0 * base_de)]
    # 贴着接缝的块长（沿横向）：两边都是块就拼起来算，只有一边是块就量到接缝为止
    mt = mask.T
    down, up = runs(mt)
    typ = typical_unit(mt)
    end, start = mt[n - 1], mt[0]
    length = np.where(end & start, up[n - 1] + down[0], np.where(end, up[n - 1], down[0]))
    touch = (end | start) & (length < n)
    span = max(3, int(0.4 * typical_unit(mask)))  # 至少有块高的 40% 才算：更短的是遮罩在拐角的毛刺
    short = [(y0, y1, float(length[y0:y1].min() / typ)) for y0, y1 in groups(touch & (length < 0.6 * typ)) if y1 - y0 >= span] if typ else []
    sliver = [g for g in short if g[2] < 0.35]  # 又薄又碎的半行 / 半列：生图边上被截下的一小条
    short = [g for g in short if g[2] >= 0.35]
    return bad, short, sliver, base_de


def cmd_seamcheck(argv):
    o, paths = options(argv, dict(out=None))
    if len(paths) not in (1, 2):
        raise SystemExit("用法：seamcheck <基础色> [<高度图>] [--out 错开半张.png]")
    size = 512
    bc = load(paths[0], "RGB", (size, size))
    h = load(paths[1], "RGB", (size, size)) if len(paths) == 2 else bc
    mask = unit_mask([np.repeat(lum(h)[..., None], 3, -1)])
    lab = to_lab(bc)
    band = max(3, size // 40)
    problems = slivers = 0
    for name, l, m in (("左右接缝（竖线）", lab, mask), ("上下接缝（横线）", np.swapaxes(lab, 0, 1), mask.T)):
        bad, short, sliver, base_de = seam_axis(l, m, band)
        print(f"{name}：块内颜色跨一条竖线的正常差别 ΔE≈{base_de:.1f}")
        for y0, y1, de in bad:
            print(f"  图：{y0 * 100 // size}%–{y1 * 100 // size}% 处跨缝的块两半颜色 / 纹理对不上（ΔE {de:.1f}）")
        for y0, y1, r in sliver:
            print(f"  图：{y0 * 100 // size}%–{y1 * 100 // size}% 处贴着接缝有一条只有正常块 {r:.0%} 的碎条（半行 / 半列）")
        for y0, y1, r in short:
            print(f"  块：{y0 * 100 // size}%–{y1 * 100 // size}% 处贴着接缝的块只有正常长度的 {r:.0%}")
        problems += len(bad)
        slivers += len(sliver)
        if not (bad or sliver or short):
            print("  没发现问题")
    if problems:
        print("结论：图的问题（原图两边不是同一块的两截）。脚本裁切修不好：错开半张让 GPT 只重画中间十字带，见 texture-maps.md「检查」。")
    elif slivers:
        print("结论：有碎条。常见是生图底边 / 右边多出半行 / 半列，块按行列对齐时 seamfix 裁掉就好（盖瓦实测）：先 seamfix 再跑一次 seamcheck，碎条还在才是图的问题（错缝的砖往往裁不掉）。")
    else:
        print("结论：图没问题。只有截短的块时，upres.py 重建会把它们和隔壁合并（--min-unit）。")
    if o["out"]:
        save(np.roll(bc, (size // 2, size // 2), (0, 1)), o["out"])
        print(f"错开半张（接缝在正中十字线上）→ {o['out']}")


# ---------- unitsize ----------
def axis_period(l, lo):
    """一条亮度曲线的周期（自相关峰），lo 是最小周期"""
    p = l - l.mean()
    ac = np.correlate(p, p, "full")[len(p) - 1:]
    return lo + int(np.argmax(ac[lo:len(p) // 2]))


def cmd_unitsize(argv):
    """按物体直径量重复单元：参考图和渲染图上各给圆柱的 中心 x、直径、上下范围，在圆柱正中（投影变形最小）
    沿横、纵两个方向求亮度的周期，输出「直径 ÷ 周期」和 TileSize / TileAspect 该乘的系数。
    人眼数单元容易数错（石砖数多了、盖瓦数少了，都差 1.3 倍）；两个方向要分别量。"""
    o, paths = options(argv, dict(ref=None, render=None))
    if len(paths) != 2 or not o["ref"] or not o["render"]:
        raise SystemExit("用法：unitsize <参考图> <渲染图> --ref cx,直径,y0,y1 --render cx,直径,y0,y1")

    def measure(path, spec):
        cx, d, y0, y1 = [float(v) for v in spec.split(",")]
        a = lum(load(path)).astype(np.float64) * 255
        cols = a[int(y0):int(y1), int(cx - 0.18 * d):int(cx + 0.18 * d)].mean(0)
        rows = a[int(y0):int(y1), int(cx - 0.12 * d):int(cx + 0.12 * d)].mean(1)
        px, py = axis_period(cols, int(d * 0.04)), axis_period(rows, int(d * 0.08))
        return d / px, d / py, px, py

    rx, ry, rpx, rpy = measure(paths[0], o["ref"])
    cx_, cy_, cpx, cpy = measure(paths[1], o["render"])
    print(f"横向：参考 直径 ≈ {rx:.2f} 个单元（周期 {rpx}px），渲染 {cx_:.2f} 个（{cpx}px）")
    print(f"纵向：参考 直径 ≈ {ry:.2f} 个单元（周期 {rpy}px），渲染 {cy_:.2f} 个（{cpy}px）")
    fy = cy_ / ry          # TileSize 乘这个：渲染的单元比参考大时 < 1
    fx = cx_ / rx          # 横向宽度要乘这个
    print(f"建议：TileSize × {fy:.3f}，TileAspect × {fx / fy:.3f}（横向总共 × {fx:.3f}）")
    print("看比值不看绝对数：周期取的是圆柱正中一段的亮度自相关，可能是单元的倍数或块面纹理的小周期（错缝的砖横向就是），两边取到同一种时比值仍然可信；两边差得离谱时把 y0..y1 收到单元清楚的范围再量")


# ---------- regap ----------
def cmd_regap(argv):
    """把按列（或按行）对齐的块之间的缝调到目标宽度：每块以列中心为轴收窄 / 放宽，缝里用原来缝里的东西补。

    为什么要有：精确比例 GPT 不太听（盖瓦实测：要「缝宽约为瓦宽的 40%」，画出来只有 19%），而覆盖层（苔藓）
    长在缝里，缝有多宽决定覆盖层的面积。块按列对齐时这是一个只沿一个方向的重映射，基础色和高度图用同一个映射，仍然逐像素对齐。"""
    o, paths = options(argv, dict(out_dir=None, gap="0.4", axis="x"))
    if len(paths) != 2 or not o["out_dir"]:
        raise SystemExit("用法：regap <基础色> <高度图> --out-dir <目录> [--gap 0.4] [--axis x|y]")
    ims = [Image.open(p) for p in paths]
    size = ims[0].size
    arrs = [np.asarray(im.convert("RGB"), np.float32) / 255.0 for im in ims]
    if o["axis"] == "y":
        arrs = [np.swapaxes(a, 0, 1) for a in arrs]
    h = lum(arrs[1]).astype(np.float64)
    n = h.shape[1]
    mask = blur(h, 2.0) > (np.percentile(h, 15) + np.percentile(h, 85)) / 2
    cov = blur(np.repeat(mask.mean(0, keepdims=True), 8, 0), 2.0)[0]  # 每一列里块占的比例
    # 列的周期：覆盖率曲线的自相关峰（排除太小的周期）
    c = cov - cov.mean()
    ac = np.real(np.fft.ifft(np.abs(np.fft.fft(c)) ** 2))
    lo = n // 40
    period = lo + int(np.argmax(ac[lo:n // 2]))
    count = max(1, round(n / period))
    period = n / count
    # 缝的位置：按周期折叠后覆盖率最低的相位
    phase_cov = np.array([cov[(np.arange(count) * period + ph).astype(int) % n].mean() for ph in range(int(period))])
    g0 = float(np.argmin(phase_cov))
    # 缝只算「缝芯」：这一列几乎没有块的部分。按 0.5 算会把块两侧的斜边（拱形瓦的边）也算进缝，
    # 量出来的比例和肉眼看到的不一样，填缝时还会把斜边复制进缝里成了竖条（盖瓦实测）
    gap_now = float((phase_cov < 0.12).mean())
    unit_now = 1 - gap_now
    target = float(o["gap"])
    unit_new = 1 / (1 + target)             # 新的块宽（占周期的比例）：缝 / 块 = target
    s = unit_new / max(unit_now, 1e-3)
    print(f"{count} 列，周期 {period:.1f}px；现在缝宽 / 块宽 = {gap_now / max(unit_now, 1e-3):.2f}，目标 {target:.2f} → 块宽缩放 {s:.3f}")
    if s > 1.0:
        print("  目标比现在窄：块会被放宽，缝变窄")
    # 输出的每一列 x 对应源图的哪一列：块内按中心缩放，缩出来的缝从原来的缝里镜像取（缝里一般是均匀的底层材质）
    x = np.arange(n, dtype=np.float64)
    k = np.floor((x - g0) / period)
    left = g0 + k * period                   # 这个周期起点（缝的中心）
    u = (x - left) / period - 0.5            # -0.5..0.5，0 = 块中心
    u_src = u / s
    half_gap = max(gap_now / 2, 1e-3)        # 缝以周期边界为中心，块边到周期边界是半个缝宽
    edge = 0.5 - half_gap
    # 超出块的部分：从块边往外，在这半个缝宽里来回镜像取（填进来的都是原来缝里的东西）
    over = np.maximum(np.abs(u_src) - edge, 0.0)
    d = np.mod(over, 2 * half_gap)
    d = np.where(d <= half_gap, d, 2 * half_gap - d)
    u_fill = np.where(np.abs(u_src) <= edge, u_src, np.sign(u) * (edge + d))
    src = left + (u_fill + 0.5) * period
    out = Path(o["out_dir"])
    out.mkdir(parents=True, exist_ok=True)
    x0 = np.floor(src).astype(int) % n
    x1 = (x0 + 1) % n
    w = (src - np.floor(src))[None, :, None]
    for p, im, a in zip(paths, ims, arrs):
        r = a[:, x0] * (1 - w) + a[:, x1] * w
        if o["axis"] == "y":
            r = np.swapaxes(r, 0, 1)
        res = Image.fromarray((np.clip(r, 0, 1) * 255 + 0.5).astype(np.uint8), "RGB")
        if im.mode in ("L", "I;16", "I"):
            res = res.convert("L")
        dst = out / Path(p).name
        res.save(dst)
        print(f"  → {dst}")


# ---------- delight ----------
def light_amp(l, h):
    """和 imgtool.py light 同一把尺子：块内侧靠边的一圈，亮度对边的朝向做一阶拟合。返回 (朝光的边比平均亮多少, 方向角)。"""
    k = l.shape[0] / 1024.0
    solid = blur((blur(h, 2.0 * k) > (np.percentile(h, 15) + np.percentile(h, 85)) / 2).astype(np.float64), 4.0 * k)
    gx = (np.roll(solid, -1, 1) - np.roll(solid, 1, 1)) * 0.5
    gy = (np.roll(solid, -1, 0) - np.roll(solid, 1, 0)) * 0.5
    mag = np.hypot(gx, gy)
    rim = (solid > 0.5) & (solid < 0.9) & (mag > 1e-3)
    if rim.mean() < 0.01:
        return 0.0, 0.0
    lb = blur(l, 1.0 * k)
    A = np.stack([np.ones(rim.sum()), -gx[rim] / mag[rim], -gy[rim] / mag[rim]], 1)
    m, ca, cb = np.linalg.lstsq(A, lb[rim], rcond=None)[0]
    return float(np.hypot(ca, cb) / max(m, 1e-4)), float(np.degrees(np.arctan2(cb, ca)) % 360)


def cmd_delight(argv):
    """去掉基础色里画进去的方向性光照。

    光照在基础色里的样子：朝某个方向的坡面普遍更亮、背对的更暗。坡面朝向可以从对齐的高度图算出来，
    所以把「对数亮度 ≈ 常数 + 各尺度坡度的线性组合」做最小二乘，拟合出来的那部分就是光照，按比例除掉。
    只去掉和坡度方向相关的明暗：色斑、笔触、块与块的颜色差别、缝里的积灰（不分方向）都保留，色相不变。"""
    o, paths = options(argv, dict(out=None, strength="auto", scales="1,3,8,20"))
    if len(paths) != 2 or not o["out"]:
        raise SystemExit("用法：delight <基础色> <高度图> --out <输出> [--strength auto|数值] [--scales 1,3,8,20]")
    im = Image.open(paths[0]).convert("RGB")
    size = im.size
    bc = np.asarray(im, np.float32) / 255.0
    h = load(paths[1], "L", size).astype(np.float64)
    h = np.clip((h - np.percentile(h, 1)) / max(np.percentile(h, 99) - np.percentile(h, 1), 1e-4), 0, 1)
    lin = np.where(bc > 0.04045, ((bc + 0.055) / 1.055) ** 2.4, bc / 12.92).astype(np.float64)
    y = np.log(np.maximum(lin @ np.array([0.2126, 0.7152, 0.0722]), 1e-4))
    k = size[0] / 1024.0
    unit = blur((blur(h, 2.0 * k) > (np.percentile(h, 15) + np.percentile(h, 85)) / 2).astype(np.float64), 2.0 * k)
    feats = []
    for s in (float(v) for v in o["scales"].split(",")):
        hs = blur(h, s * k)
        gx = (np.roll(hs, -1, 1) - np.roll(hs, 1, 1)) * 0.5
        gy = (np.roll(hs, -1, 0) - np.roll(hs, 1, 0)) * 0.5
        for g in (gx, gy):
            g = g / max(float(g.std()), 1e-8)
            feats += [g * unit, g * (1 - unit)]  # 块面和缝里的受光方式不同，各拟合一套
    F = np.stack([f.ravel() for f in feats], 1)
    rng = np.random.default_rng(0)
    idx = rng.choice(F.shape[0], min(F.shape[0], 400_000), replace=False)
    A = np.concatenate([np.ones((idx.size, 1)), F[idx]], 1)
    coef = np.linalg.lstsq(A, y.ravel()[idx], rcond=None)[0]
    shade = (F @ coef[1:]).reshape(y.shape)
    def apply(st):
        out_lin = lin * np.exp(-st * shade)[..., None]
        out_lin *= lin.mean((0, 1)) / np.maximum(out_lin.mean((0, 1)), 1e-6)  # 整体平均色不变
        return np.where(out_lin > 0.0031308, 1.055 * np.power(np.clip(out_lin, 0, None), 1 / 2.4) - 0.055, out_lin * 12.92)

    before, d0 = light_amp(lum(bc).astype(np.float64), h)
    if o["strength"] == "auto":
        # 最合适的强度因材质而异（石砖 1.0、盖瓦 0.7；大了方向会反过来）：试一组，取边的方向性明暗最小的
        tries = [(light_amp(lum(np.clip(apply(s), 0, 1)).astype(np.float64), h)[0], s) for s in np.arange(0.3, 1.61, 0.1)]
        st = float(min(tries)[1])
        print("试过的强度 → 残留：" + "  ".join(f"{s:.1f}→{200 * a:.0f}%" for a, s in tries))
    else:
        st = float(o["strength"])
    out = apply(st)
    save(out.astype(np.float32), o["out"])
    after, d1 = light_amp(lum(np.clip(out, 0, 1)).astype(np.float64), h)
    expl = 1 - float(np.var(y.ravel()[idx] - A @ coef)) / max(float(np.var(y.ravel()[idx])), 1e-12)
    print(f"拟合出的光照占亮度变化的 {expl:.0%}，去掉强度 {st:.2g}")
    print(f"边的方向性明暗（同 imgtool light）：{200 * before:.0f}% → {200 * after:.0f}%  → {o['out']}")
    if after > 0.035:
        flipped = min(abs(d1 - d0), 360 - abs(d1 - d0)) > 90
        print("  方向反过来了：去过头，调小 --strength" if flipped else
              "  还剩一些：加大 --strength（1.2–1.4），或这部分不是光照（比如每块真的一边磨损更多）")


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
    cmds = {"bake": cmd_bake, "seamfix": cmd_seamfix, "seamcheck": cmd_seamcheck, "delight": cmd_delight, "regap": cmd_regap, "unitsize": cmd_unitsize, "score": cmd_score, "colorfix": cmd_colorfix, "sheet": cmd_sheet}
    if not a or a[0] not in cmds:
        print(__doc__)
        return
    cmds[a[0]](a[1:])


if __name__ == "__main__":
    main()
