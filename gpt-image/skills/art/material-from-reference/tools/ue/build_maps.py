"""从 GPT 生成的基础色 + 高度图烘焙出 UE 用的整套贴图。

输入：materials.json 里每个材质的 base_color / height（Textures/BaseColor、Textures/Height 下的原图）
输出（Textures/Final/）：
  T_Stylized_<名>_BC.png   基础色（sRGB）
  T_Stylized_<名>_H.png    高度（线性，0 = 最低，1 = 最高）
  T_Stylized_<名>_N.png    法线（DirectX 约定，UE 直接用）
  T_Stylized_<名>_ORM.png  R = AO，G = 粗糙度，B = 金属度（线性）
另外输出一张简单打光的预览图，用来和参考图对比。

height 填 "from_base_color" 时不用高度原图，由底色亮度模糊（height_blur 像素）推出平缓起伏，用于灰泥这类平滑表面。

用法：python build_maps.py [材质名 ...] [--preview 目录]

材料目录（放 Textures/ 和 materials.json 的目录）：环境变量 MATERIAL_KIT 指定；
不指定时用当前目录下的 SourceArt/Environment/StylizedMaterials（本项目的位置）。
materials.json 放在材料目录或它的 Scripts/ 下；格式见同目录的 materials.example.json。
"""
import json
import os
import sys
from pathlib import Path

import numpy as np
from PIL import Image

ROOT = Path(os.environ.get("MATERIAL_KIT") or "SourceArt/Environment/StylizedMaterials").resolve()
TEX = ROOT / "Textures"


def load_config():
    for p in (ROOT / "materials.json", ROOT / "Scripts" / "materials.json"):
        if p.exists():
            return json.loads(p.read_text(encoding="utf-8"))
    raise SystemExit(f"{ROOT} 下没有 materials.json（也不在 Scripts/ 下）：用环境变量 MATERIAL_KIT 指定材料目录")


def gaussian_wrap(img, sigma):
    """环绕边界的高斯模糊（FFT），保证平铺贴图的边缘连续。"""
    h, w = img.shape
    fy = np.fft.fftfreq(h)[:, None]
    fx = np.fft.fftfreq(w)[None, :]
    kernel = np.exp(-2 * (np.pi ** 2) * (sigma ** 2) * (fx ** 2 + fy ** 2))
    return np.real(np.fft.ifft2(np.fft.fft2(img) * kernel))


def luminance(rgb):
    return rgb[..., 0] * 0.299 + rgb[..., 1] * 0.587 + rgb[..., 2] * 0.114


def edges(x):
    gx = np.roll(x, -1, 1) - np.roll(x, 1, 1)
    gy = np.roll(x, -1, 0) - np.roll(x, 1, 0)
    return np.hypot(gx, gy)


def alignment(bc, height):
    """基础色和高度图是否对齐：比较两者的轮廓，返回（平移像素, 轮廓相关系数）。"""
    a = gaussian_wrap(edges(luminance(bc)), 2.0)
    b = gaussian_wrap(edges(height), 2.0)
    a = (a - a.mean()) / (a.std() + 1e-8)
    b = (b - b.mean()) / (b.std() + 1e-8)
    cross = np.real(np.fft.ifft2(np.fft.fft2(a) * np.conj(np.fft.fft2(b))))
    dy, dx = np.unravel_index(np.argmax(cross), cross.shape)
    h, w = a.shape
    dy = dy - h if dy > h // 2 else dy
    dx = dx - w if dx > w // 2 else dx
    corr = float((a * np.roll(b, (dy, dx), (0, 1))).mean())
    return (int(dx), int(dy)), corr


def seam_error(img):
    """平铺接缝误差：左右边、上下边像素差的均值（0–1）。"""
    return float(np.abs(img[:, 0] - img[:, -1]).mean()), float(np.abs(img[0, :] - img[-1, :]).mean())


def make_normal(height, strength):
    dx = (np.roll(height, -1, 1) - np.roll(height, 1, 1)) * 0.5 * strength
    dy = (np.roll(height, -1, 0) - np.roll(height, 1, 0)) * 0.5 * strength  # 图像 y 向下
    # DirectX 约定（UE）：绿通道正方向朝图像下方
    n = np.stack([-dx, -dy, np.ones_like(height)], -1)
    n /= np.linalg.norm(n, axis=-1, keepdims=True)
    return n


def make_ao(height, strength):
    """缝隙 AO：比周围低的地方变暗（多个尺度叠加）。"""
    cav = np.zeros_like(height)
    for sigma, weight in ((3, 0.35), (10, 0.4), (28, 0.25)):
        cav += weight * np.clip((gaussian_wrap(height, sigma) - height) * 6.0, 0, 1)
    return np.clip(1.0 - strength * cav, 0, 1)


def preview(bc, normal, ao):
    """左上方来光的简单打光预览（DirectX 法线转回向上为正的坐标）。"""
    light = np.array([-0.45, 0.55, 0.70])
    light /= np.linalg.norm(light)
    n = normal * np.array([1, -1, 1])
    lambert = np.clip((n * light).sum(-1), 0, 1)
    shade = (0.35 + 0.75 * lambert) * (0.55 + 0.45 * ao)
    return np.clip(bc * shade[..., None], 0, 1)


def to_img(x, mode):
    return Image.fromarray((np.clip(x, 0, 1) * 255 + 0.5).astype(np.uint8), mode)


def build(name, cfg, size, preview_dir):
    bc_img = Image.open(TEX / "BaseColor" / cfg["base_color"]).convert("RGB").resize((size, size), Image.LANCZOS)
    bc = np.asarray(bc_img, np.float32) / 255.0
    if cfg.get("height") == "from_base_color":
        # 平滑表面（如灰泥）没有单独的高度图：用底色亮度推平缓起伏（亮 = 高），先模糊掉细噪点
        height = gaussian_wrap(luminance(bc), float(cfg.get("height_blur", 3.0)))
    else:
        h_img = Image.open(TEX / "Height" / cfg["height"]).convert("L").resize((size, size), Image.LANCZOS)
        height = np.asarray(h_img, np.float32) / 255.0

    shift, corr = alignment(bc, height)
    lo, hi = np.percentile(height, [0.5, 99.5])
    height = np.clip((height - lo) / max(hi - lo, 1e-4), 0, 1)

    if "color" in cfg:
        # 颜色校正：把凸起部分（砖面，高度 > 0.5）的平均色拉到目标色（参考图量出来的固有色），保留贴图自己的深浅变化
        target = np.array([int(cfg["color"].lstrip("#")[i:i + 2], 16) for i in (0, 2, 4)], np.float32) / 255.0
        face = height > 0.5
        bc = np.clip((bc ** 2.2) * (target ** 2.2 / np.maximum((bc[face] ** 2.2).mean(0), 1e-4)), 0, 1) ** (1 / 2.2)

    mortar = np.zeros_like(height)
    if "mortar" in cfg:
        # 填砂浆：缝不是空槽，里面填着带砂粒的砂浆。把低于「砂浆面」的地方填到砂浆面（level + 砂粒起伏），
        # 砂浆面高过砖边倒角的地方自然压在砖边上（挤出来的砂浆）；被填的地方底色换成砂浆色、带颗粒
        mc = cfg["mortar"]
        k = size / 1024.0
        rng = np.random.default_rng(int(mc.get("seed", 7)))
        fine = gaussian_wrap(rng.standard_normal(height.shape), 0.9 * k)
        lump = gaussian_wrap(rng.standard_normal(height.shape), 5.0 * k)
        fine, lump = fine / fine.std(), lump / lump.std()
        level = mc.get("level", 0.5) + mc.get("lump", 0.05) * lump + mc.get("grain", 0.03) * fine
        mortar = np.clip((level - height) / 0.04 + 0.5, 0, 1)
        height = height * (1 - mortar) + np.maximum(level, height) * mortar
        c = np.array([int(mc["color"].lstrip("#")[i:i + 2], 16) for i in (0, 2, 4)], np.float32) / 255.0
        sand = c * (1 + mc.get("color_grain", 0.07) * fine[..., None] + 0.02 * lump[..., None])
        bc = np.clip(bc * (1 - mortar[..., None]) + sand * mortar[..., None], 0, 1)

    # 法线强度按 1024 尺寸标定，换尺寸时保持同样的坡度
    normal = make_normal(height, cfg.get("normal_strength", 5.0) * size / 1024.0)
    if "macro_normal" in cfg:
        # 块面朝向：把缝填平到 floor、模糊掉倒角后再求一次坡度，按 strength 放大叠上去。
        # 每块砖 / 石板表面的整体倾斜在高度图里只有很小的坡度，照实算几乎看不出；手刻风格靠的正是各块朝向不同、受光不同
        mc = cfg["macro_normal"]
        macro = gaussian_wrap(np.maximum(height, mc.get("floor", 0.4)), mc.get("blur", 8.0) * size / 1024.0)
        mn = make_normal(macro, mc.get("strength", 60.0) * size / 1024.0)
        slope = normal[..., :2] / normal[..., 2:] + mn[..., :2] / mn[..., 2:]
        normal = np.concatenate([slope, np.ones_like(height)[..., None]], -1)
        normal /= np.linalg.norm(normal, axis=-1, keepdims=True)
    ao = make_ao(height, cfg.get("ao_strength", 1.0))
    r_lo, r_hi = cfg.get("roughness", [0.6, 0.85])
    rough = r_hi + (r_lo - r_hi) * height
    rough = rough * (1 - mortar) + 0.96 * mortar
    metal = np.full_like(height, float(cfg.get("metallic", 0.0)))
    if "metallic_mask" in cfg:  # 只有高处是金属（如铆钉）时用
        metal = np.clip((height - cfg["metallic_mask"]) * 10, 0, 1) * float(cfg.get("metallic", 1.0))

    out = TEX / "Final"
    out.mkdir(exist_ok=True)
    stem = f"T_Stylized_{name}"
    to_img(bc, "RGB").save(out / f"{stem}_BC.png")
    to_img(height, "L").save(out / f"{stem}_H.png")
    to_img(normal * 0.5 + 0.5, "RGB").save(out / f"{stem}_N.png")
    to_img(np.stack([ao, rough, metal], -1), "RGB").save(out / f"{stem}_ORM.png")

    seam_bc = seam_error(luminance(bc))
    seam_h = seam_error(height)
    print(f"{name}: 对齐偏移 {shift} 像素，轮廓相关 {corr:.2f}；"
          f"接缝误差 基础色 左右 {seam_bc[0]:.3f} 上下 {seam_bc[1]:.3f}，高度 左右 {seam_h[0]:.3f} 上下 {seam_h[1]:.3f}")
    if abs(shift[0]) > 3 or abs(shift[1]) > 3 or corr < 0.3:
        print(f"  ⚠ {name}：高度图和基础色可能没对齐，检查后再用")

    if preview_dir:
        p = Path(preview_dir)
        p.mkdir(parents=True, exist_ok=True)
        lit = preview(bc, normal, ao)
        tiled = np.tile(lit, (1, 2, 1))  # 横向平铺两次，顺便看接缝
        sheet = np.concatenate([tiled, np.concatenate([bc, np.repeat(height[..., None], 3, -1)], 1)], 0)
        to_img(sheet, "RGB").resize((1024, 1024), Image.LANCZOS).save(p / f"{stem}_preview.png")


def main():
    args = sys.argv[1:]
    preview_dir = None
    if "--preview" in args:
        i = args.index("--preview")
        preview_dir = args[i + 1]
        del args[i:i + 2]
    cfg = load_config()
    names = args or list(cfg["materials"])
    for n in names:
        if cfg["materials"][n].get("generated_by") and not args:
            # 成品贴图由别的工具（如 upres.py 出的 8K）生成，批量烘焙时跳过，免得被覆盖；点名时照常烘
            print(f"{n}：跳过（成品由 {cfg['materials'][n]['generated_by'].split('：')[0]} 生成；要用本脚本重烘就点名）")
            continue
        build(n, cfg["materials"][n], cfg.get("size", 1024), preview_dir)


if __name__ == "__main__":
    main()
