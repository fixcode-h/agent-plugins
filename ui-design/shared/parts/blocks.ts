import { chromaKey, hasAlpha, removeFlatBackground, type Img } from '../raster.ts'
import { splitParts } from '../restore/parts.ts'
import { number, rect } from '../restore/overlay.ts'
import type { PartsBlock } from './schema.ts'

/**
 * 拆解图的切块建议：去掉绿底后按连通块切开（和还原的拆件图同一套 splitParts，断开一两个像素的同一件不拆开），
 * 按阅读顺序编号（先按行、行里从左到右）。只是建议：两件粘在一起、一件被切成两块时 AI 自己画框
 */
export function sheetBlocks(sheet: Img): PartsBlock[] {
  const parts = splitParts(sheet)
  const boxes = parts.map((p) => p.box)
  // 按行分组：框的竖直中心落在同一行带里的算一行（中件拆解图同一个控件的各态排一行）
  const sorted = [...boxes].sort((a, b) => a.y - b.y)
  const rows: (typeof boxes)[] = []
  for (const b of sorted) {
    const row = rows.at(-1)
    const cy = b.y + b.h / 2
    if (row && row.some((r) => cy > r.y && cy < r.y + r.h)) row.push(b)
    else rows.push([b])
  }
  let n = 0
  return rows.flatMap((row) => row.sort((a, b) => a.x - b.x).map((b) => ({ n: ++n, ...b })))
}

/** 去掉拆解图的底：本来透明的不动，否则先去绿色键，不是绿底再去平底 */
export function keySheet(sheet: Img): Img {
  if (hasAlpha(sheet)) return sheet
  const k = chromaKey(sheet)
  return hasAlpha(k) ? k : removeFlatBackground(sheet)
}

/** 给 AI 看的切块建议图：拆解图上画出每块的框和编号 */
export function drawBlocks(sheet: Img, blocks: PartsBlock[]): Img {
  const img = { width: sheet.width, height: sheet.height, data: sheet.data.slice() }
  const s = Math.max(2, Math.round(Math.min(img.width, img.height) / 300))
  const t = Math.max(1, Math.round(s / 1.5))
  for (const b of blocks)
    rect(img, Math.round(b.x), Math.round(b.y), Math.round(b.w), Math.round(b.h), [255, 0, 128], false, t)
  for (const b of blocks) number(img, b.n, Math.round(b.x), Math.max(0, Math.round(b.y) - 7 * s), s)
  return img
}
