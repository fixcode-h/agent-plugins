"""分层材质的离线合成：把几层材料（如 红砖 → 里层粗灰泥 → 外层灰泥）按剥落遮罩叠成一张统一的高度场，
再从这张高度场算法线 / AO，输出一套普通的 BC / H / N / ORM。

为什么离线合成而不是在材质里实时混合：层与层之间的断面、砖的倒角、上层压在下层上的接触阴影，都要从「同一张高度场」
算出来才对得上；材质里的视差（M_EnvSurface 的 ParallaxDepth）也只需要这一张高度图。

输入：materials.json 的 composites.<名>：
  mask      剥落遮罩原图（Textures/Height 下）：黑 = 露出最下层，中灰 = 中层，白 = 最上层
  layers    从下到上的层，每层：
              material   materials 里的名字（取它的 base_color / height 原图）
              tiling     这一层在一张合成贴图里平铺几次（整数）
              base, amp  这层的高度 = base + amp × (自身高度 − 0.5)，0–1
              color      目标主色（hex）：把这层的平均色校正到它
              color_low  可选：这层凹处（自身高度低的地方，如砖缝）的目标色
              roughness  [高处, 凹处]
  thresholds 遮罩分层的阈值（层数 − 1 个）
  edge_width 分层边缘的过渡宽度（遮罩值）；越小断面越陡
  chip       断面的碎裂程度：用粗灰泥的颗粒扰动遮罩边缘
  rim        最上层边缘翘起的高度（0–1 高度）和提亮比例
  depth      整个高度范围的真实深度，占一张贴图边长的比例；法线按它算，材质实例的 ParallaxDepth 填同一个数
输出（Textures/Final/）：T_Stylized_<名>_{BC,H,N,ORM}.png

用法：python build_composite.py [名字 ...] [--preview 目录]
材料目录同 build_maps.py（环境变量 MATERIAL_KIT）。
"""
import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parent))
from build_maps import TEX, gaussian_wrap, load_config, luminance, make_normal, to_img  # noqa: E402


def hex_rgb(h):
    h = h.lstrip("#")
    return np.array([int(h[i:i + 2], 16) for i in (0, 2, 4)], np.float32) / 255.0


def srgb_to_lin(c):
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)


def lin_to_srgb(c):
    c = np.clip(c, 0, 1)
    return np.where(c <= 0.0031308, c * 12.92, 1.055 * c ** (1 / 2.4) - 0.055)


def smoothstep(lo, hi, x):
    t = np.clip((x - lo) / max(hi - lo, 1e-6), 0, 1)
    return t * t * (3 - 2 * t)


def load_tiled(path, size, tiling, mode):
    n = int(tiling)
    img = Image.open(path).convert(mode).resize((size // n, size // n), Image.LANCZOS)
    a = np.asarray(img, np.float32) / 255.0
    return np.tile(a, (n, n) + ((1,) if a.ndim == 3 else ()))


def load_layer(cfg, mats, size):
    src = mats[cfg["material"]]
    bc = srgb_to_lin(load_tiled(TEX / "BaseColor" / src["base_color"], size, cfg.get("tiling", 1), "RGB"))
    if src["height"] == "from_base_color":
        h = gaussian_wrap(luminance(bc), 4.0)
    else:
        h = load_tiled(TEX / "Height" / src["height"], size, cfg.get("tiling", 1), "L")
    lo, hi = np.percentile(h, [0.5, 99.5])
    h = np.clip((h - lo) / max(hi - lo, 1e-4), 0, 1)

    # 颜色校正：把平均色拉到目标色（保留贴图自己的深浅斑驳）；有 color_low 时凹处单独校正（砖缝）
    high = smoothstep(0.35, 0.6, h)[..., None] if "color_low" in cfg else np.ones_like(h)[..., None]

    def recolor(weight, target_hex):
        mean = (bc * weight).sum((0, 1)) / max(weight.sum(), 1e-6)
        return bc * (srgb_to_lin(hex_rgb(target_hex)) / np.maximum(mean, 1e-4))

    col = recolor(high, cfg["color"])
    if "color_low" in cfg:
        col = col * high + recolor(1 - high, cfg["color_low"]) * (1 - high)
    var = float(cfg.get("color_variation", 1.0))  # <1 压平斑驳
    mean_all = col.mean((0, 1))
    col = mean_all + (col - mean_all) * var if "color_low" not in cfg else col
    r_hi, r_lo = cfg.get("roughness", [0.85, 0.95])
    rough = r_lo + (r_hi - r_lo) * h
    return np.clip(col, 0, 1), h, rough


def cavity_ao(height, scale, strength):
    cav = np.zeros_like(height)
    for sigma, weight in ((3, 0.3), (10, 0.4), (30, 0.3)):
        cav += weight * np.clip((gaussian_wrap(height, sigma * scale) - height) * 5.0, 0, 1)
    return np.clip(1.0 - strength * cav, 0, 1)


def lit_preview(bc, normal, ao):
    light = np.array([-0.5, 0.5, 0.7])
    light /= np.linalg.norm(light)
    n = normal * np.array([1, -1, 1])
    lam = np.clip((n * light).sum(-1), 0, 1)
    return lin_to_srgb(bc * ((0.3 + 0.9 * lam) * (0.5 + 0.5 * ao))[..., None])


def build(name, cfg, mats, preview_dir):
    size = int(cfg.get("size", 2048))
    scale = size / 1024.0
    layers = [load_layer(l, mats, size) for l in cfg["layers"]]

    m = np.asarray(Image.open(TEX / "Height" / cfg["mask"]).convert("L").resize((size, size), Image.LANCZOS), np.float32) / 255.0
    lo, hi = np.percentile(m, [1.0, 99.0])
    m = np.clip((m - lo) / max(hi - lo, 1e-4), 0, 1)
    # 断面碎裂：用最粗那层的颗粒（去掉低频）扰动遮罩，分层边缘就不是一条光滑的线
    grain = layers[min(1, len(layers) - 1)][1]
    grain = grain - gaussian_wrap(grain, 10 * scale)
    grain = np.clip(grain / (grain.std() + 1e-6), -2.5, 2.5)
    grain = gaussian_wrap(grain, 1.2 * scale)
    m = m + float(cfg.get("chip", 0.04)) * grain

    w = float(cfg.get("edge_width", 0.05))
    alphas = [smoothstep(t - w, t + w, m) for t in cfg["thresholds"]]

    # 最上层的翘边：靠近自己边缘的一圈略微抬高、提亮
    top = alphas[-1]
    rim_h, rim_c = cfg.get("rim", [0.03, 0.05])
    rim = top * np.clip(1 - gaussian_wrap(top, 7 * scale), 0, 1) * 2.0
    rim = np.clip(rim, 0, 1)

    height = np.zeros((size, size), np.float32)
    color = np.zeros((size, size, 3), np.float32)
    rough = np.zeros((size, size), np.float32)
    for i, (lc, (col, h, r)) in enumerate(zip(cfg["layers"], layers)):
        lh = lc["base"] + lc["amp"] * (h - 0.5)
        if i == len(layers) - 1:
            lh = lh + rim_h * rim
            col = col * (1 + rim_c * rim[..., None])
        if i == 0:
            height, color, rough = lh, col, r
        else:
            a = alphas[i - 1]
            # 上面的层不会低于下面的层：边缘过渡处取较高者，断面是一道实心的墙
            height = height * (1 - a) + np.maximum(lh, height) * a
            color = color * (1 - a[..., None]) + col * a[..., None]
            rough = rough * (1 - a) + r * a
    height = np.clip(gaussian_wrap(height, 0.5 * scale), 0, 1)

    depth_px = float(cfg.get("depth", 0.04)) * size
    normal = make_normal(height, depth_px)
    ao = cavity_ao(height, scale, float(cfg.get("ao_strength", 1.0)))

    out = TEX / "Final"
    stem = f"T_Stylized_{name}"
    to_img(lin_to_srgb(color), "RGB").save(out / f"{stem}_BC.png")
    to_img(height, "L").save(out / f"{stem}_H.png")
    to_img(normal * 0.5 + 0.5, "RGB").save(out / f"{stem}_N.png")
    to_img(np.stack([ao, rough, np.zeros_like(ao)], -1), "RGB").save(out / f"{stem}_ORM.png")
    cover = [float((a > 0.5).mean()) for a in alphas]
    print(f"{name}: {size}px，各层覆盖（从第二层起）{', '.join(f'{c * 100:.0f}%' for c in cover)}，深度 {depth_px:.0f}px")

    if preview_dir:
        p = Path(preview_dir)
        p.mkdir(parents=True, exist_ok=True)
        lit = lit_preview(color, normal, ao)
        to_img(lit, "RGB").resize((1024, 1024), Image.LANCZOS).save(p / f"{stem}_lit.png")
        c = size // 2
        to_img(lit[c - 300:c + 300, c - 400:c + 400], "RGB").save(p / f"{stem}_lit_crop.png")


def main():
    args = sys.argv[1:]
    preview_dir = None
    if "--preview" in args:
        i = args.index("--preview")
        preview_dir = args[i + 1]
        del args[i:i + 2]
    cfg = load_config()
    for n in args or list(cfg["composites"]):
        build(n, cfg["composites"][n], cfg["materials"], preview_dir)


if __name__ == "__main__":
    main()
