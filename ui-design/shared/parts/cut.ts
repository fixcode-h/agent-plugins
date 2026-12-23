import { contentBox, crop, type Img } from '../raster.ts'
import type { Box } from '../restore/schema.ts'

/**
 * 切件：从去过底的拆解图里按框（或几块建议的并集）切下一件，收紧到不透明的范围，再把边上一圈半透明的残绿去掉
 */

/** 几个框的并集 */
export function unionBox(list: Box[]): Box {
  const x0 = Math.min(...list.map((b) => b.x))
  const y0 = Math.min(...list.map((b) => b.y))
  const x1 = Math.max(...list.map((b) => b.x + b.w))
  const y1 = Math.max(...list.map((b) => b.y + b.h))
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }
}

/** 收 1 像素：挨着全透明像素、本身半透明的边缘像素直接透明（去色键后残留的绿边） */
function shrinkEdge(img: Img) {
  const { width: W, height: H, data } = img
  const out = new Uint8Array(data)
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const o = (y * W + x) * 4
      if (data[o + 3] === 0 || data[o + 3] === 255) continue
      const near = [
        [x - 1, y],
        [x + 1, y],
        [x, y - 1],
        [x, y + 1],
      ].some(([i, j]) => i < 0 || j < 0 || i >= W || j >= H || data[(j * W + i) * 4 + 3] === 0)
      if (near) out[o + 3] = 0
    }
  return { width: W, height: H, data: out }
}

/** 从去过底的拆解图切一件；框里什么都没有时返回 undefined */
export function cutFromSheet(keyed: Img, box: Box): Img | undefined {
  const raw = crop(keyed, box.x, box.y, box.w, box.h)
  const tight = contentBox(raw, 40)
  if (!tight) return undefined
  return shrinkEdge(crop(raw, tight.x, tight.y, tight.w, tight.h))
}
