import { blank, contentBox, crop, paste, resize, type Img } from '../raster.ts'
import { number, rect } from '../restore/overlay.ts'
import type { Box } from '../restore/schema.ts'

/**
 * 切件：从去过底的拆解图里按框（或几块建议的并集）切下一件，收紧到不透明的范围，再把边上一圈半透明的残绿去掉；
 * 从原画抠的原样裁（原画没有绿底，透明交给搭界面时的切图那一步判断）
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

/** 从原画抠一件（原样，不去底） */
export const cutFromConcept = (art: Img, box: Box) => crop(art, box.x, box.y, box.w, box.h)

/**
 * 切下的件拼成一张小图给 AI 核对：每件缩到格子里，深色棋盘底能看出透明的边，左上角是第几件（和返回列表的顺序一致）
 */
export function contactSheet(imgs: Img[], cell = 128, cols = 6): Img {
  const rows = Math.max(1, Math.ceil(imgs.length / cols))
  const pad = 8
  const W = Math.min(cols, Math.max(1, imgs.length)) * (cell + pad) + pad
  const H = rows * (cell + pad) + pad
  const out = blank(W, H, [30, 30, 34, 255])
  imgs.forEach((img, i) => {
    const x = pad + (i % cols) * (cell + pad)
    const y = pad + Math.floor(i / cols) * (cell + pad)
    // 棋盘格：透明的地方看得出来
    for (let j = 0; j < cell; j += 8)
      for (let k = 0; k < cell; k += 8) if (((j + k) / 8) % 2 === 0) rect(out, x + k, y + j, 8, 8, [48, 48, 54], true)
    const s = Math.min(1, (cell - 4) / Math.max(img.width, img.height))
    const w = Math.max(1, Math.round(img.width * s))
    const h = Math.max(1, Math.round(img.height * s))
    paste(out, s < 1 ? resize(img, w, h) : img, x + Math.round((cell - w) / 2), y + Math.round((cell - h) / 2))
    number(out, i + 1, x, y, 2)
  })
  return out
}
