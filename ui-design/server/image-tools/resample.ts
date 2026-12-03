import type { Img } from '../image.ts'

/**
 * Lanczos 重采样（可分离，先横后纵）。面板的 resize（shared/raster.ts）放大时是双线性，
 * 生成流程里只是把出图对齐到界面尺寸，够用；用户在图片资源上手动「缩放 / 高清化」时要的是尽量清楚，
 * 双线性放大 2× 以上明显发糊，所以这里单独做一份高质量的。
 * 颜色按透明度预乘后再插值：不预乘时透明像素的 RGB（一般是黑的）会被混进边缘，抠好的图标放大后一圈发黑。
 */

const lanczos = (x: number, a: number) => {
  if (x === 0) return 1
  if (x <= -a || x >= a) return 0
  const px = Math.PI * x
  return (a * Math.sin(px) * Math.sin(px / a)) / (px * px)
}

/** 一个方向上每个输出像素取哪些源像素、各占多少权重（已归一化） */
function taps(from: number, to: number, a: number) {
  const scale = to / from
  // 缩小时把核按比例拉宽，相当于先低通再取样，不然细线和花纹会出摩尔纹
  const stretch = scale < 1 ? 1 / scale : 1
  const support = a * stretch
  const out: { start: number; w: Float32Array }[] = []
  for (let i = 0; i < to; i++) {
    const center = (i + 0.5) / scale - 0.5
    const lo = Math.max(0, Math.ceil(center - support))
    const hi = Math.min(from - 1, Math.floor(center + support))
    const w = new Float32Array(Math.max(1, hi - lo + 1))
    let sum = 0
    for (let j = lo; j <= hi; j++) {
      const v = lanczos((j - center) / stretch, a)
      w[j - lo] = v
      sum += v
    }
    // 边上的核被截掉一半，重新归一化，边缘亮度不变
    if (sum !== 0) for (let k = 0; k < w.length; k++) w[k] /= sum
    else w[0] = 1
    out.push({ start: lo, w })
  }
  return out
}

const clamp255 = (v: number) => (v <= 0 ? 0 : v >= 255 ? 255 : Math.round(v))

/** 缩放到精确的宽高；a 是 Lanczos 的瓣数（3 是常用的画质 / 速度折中） */
export function lanczosResize(img: Img, width: number, height: number, a = 3): Img {
  width = Math.max(1, Math.round(width))
  height = Math.max(1, Math.round(height))
  if (img.width === width && img.height === height) return { width, height, data: new Uint8Array(img.data) }
  const src = img.data
  const tx = taps(img.width, width, a)
  const ty = taps(img.height, height, a)
  // 横向：结果是预乘过的浮点 RGBA（颜色 × 透明度 / 255）
  const mid = new Float32Array(width * img.height * 4)
  for (let y = 0; y < img.height; y++) {
    const row = y * img.width
    for (let x = 0; x < width; x++) {
      const { start, w } = tx[x]
      let r = 0
      let g = 0
      let b = 0
      let al = 0
      for (let k = 0; k < w.length; k++) {
        const o = (row + start + k) * 4
        const alpha = src[o + 3]
        const f = (alpha / 255) * w[k]
        r += src[o] * f
        g += src[o + 1] * f
        b += src[o + 2] * f
        al += alpha * w[k]
      }
      const m = (y * width + x) * 4
      mid[m] = r
      mid[m + 1] = g
      mid[m + 2] = b
      mid[m + 3] = al
    }
  }
  const out = new Uint8Array(width * height * 4)
  for (let y = 0; y < height; y++) {
    const { start, w } = ty[y]
    for (let x = 0; x < width; x++) {
      let r = 0
      let g = 0
      let b = 0
      let al = 0
      for (let k = 0; k < w.length; k++) {
        const m = ((start + k) * width + x) * 4
        r += mid[m] * w[k]
        g += mid[m + 1] * w[k]
        b += mid[m + 2] * w[k]
        al += mid[m + 3] * w[k]
      }
      const o = (y * width + x) * 4
      const alpha = clamp255(al)
      // 负瓣会让几乎透明的地方算出极小的 alpha，颜色除下来会爆：透明的像素颜色留 0
      if (alpha === 0) continue
      const k = 255 / Math.max(al, 1e-3)
      out[o] = clamp255(r * k)
      out[o + 1] = clamp255(g * k)
      out[o + 2] = clamp255(b * k)
      out[o + 3] = alpha
    }
  }
  return { width, height, data: out }
}

/**
 * 反锐化掩模（3×3），只取不透明邻居算模糊：面板的 sharpen 把透明像素（RGB 多是 0）也算进模糊，
 * 透明图标的边缘会被提亮出一圈白边。amount 0~1，只动颜色不动透明度
 */
export function sharpenAlphaAware(img: Img, amount: number): Img {
  const { width: w, height: h, data } = img
  const out = new Uint8Array(data)
  if (amount <= 0) return { width: w, height: h, data: out }
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4
      if (data[o + 3] === 0) continue
      let r = 0
      let g = 0
      let b = 0
      let n = 0
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy
        if (yy < 0 || yy >= h) continue
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx
          if (xx < 0 || xx >= w) continue
          const q = (yy * w + xx) * 4
          const al = data[q + 3]
          if (!al) continue
          r += data[q] * al
          g += data[q + 1] * al
          b += data[q + 2] * al
          n += al
        }
      }
      const blur = [r / n, g / n, b / n]
      for (let c = 0; c < 3; c++) out[o + c] = clamp255(data[o + c] + amount * 2 * (data[o + c] - blur[c]))
    }
  return { width: w, height: h, data: out }
}
