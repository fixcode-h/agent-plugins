import { crop, resize, type Img } from '../raster.ts'
import { fillHoles, holesOf } from '../restore/assets.ts'
import { parentsOf } from '../restore/compile.ts'
import { detectElements } from '../restore/detect.ts'
import { PART_MIN_SCORE, partScore } from '../restore/parts.ts'
import { CONTAINER_KINDS, type Box, type RestoreElement } from '../restore/schema.ts'

/**
 * 对位：把切下的件贴回原画找位置。GPT 重画的件和原画大小不一样，所以不逐像素滑窗找：
 * 先用还原的算法从原画里量出所有元素框（detect.ts，只算一次），宽高比相近的框逐个比（restore/parts.ts 的 partScore，
 * 容器拿挖掉子元素、补成底色的样子比，因为拆解图里的容器是空的）；分数最高的是它的位置，
 * 大小差不多、分数也够的其余框是重复的位置（格子、页签）。量不出框的（和背景糊在一起的）再在缩小的原画上粗找一遍
 */

export interface Placement {
  box?: Box
  score: number
  instances: { x: number; y: number }[]
  /** 重复的件：横竖间距（原画像素） */
  gap?: [number, number]
}

export interface PlaceCtx {
  art: Img
  /** 原画里量出的元素框（不含背景、文字） */
  candidates: RestoreElement[]
  parents: Map<string, string | undefined>
}

export function placeContext(art: Img): PlaceCtx {
  const all = detectElements(art).elements
  const candidates = all.filter((e) => e.kind !== 'background' && e.kind !== 'text')
  return { art, candidates, parents: parentsOf(all) }
}

const small = (img: Img, side = 48) => {
  const k = side / Math.max(img.width, img.height)
  return k >= 1 ? img : resize(img, Math.max(4, Math.round(img.width * k)), Math.max(4, Math.round(img.height * k)))
}

const center = (b: Box) => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 })
const inside = (p: { x: number; y: number }, b: Box) => p.x >= b.x && p.x <= b.x + b.w && p.y >= b.y && p.y <= b.y + b.h

/** 一个框里原画的样子：容器挖掉装着的元素，补成自己的底色 */
function targetOf(ctx: PlaceCtx, e: RestoreElement) {
  const b = { x: Math.round(e.box.x), y: Math.round(e.box.y), w: Math.round(e.box.w), h: Math.round(e.box.h) }
  const raw = crop(ctx.art, b.x, b.y, Math.max(1, b.w), Math.max(1, b.h))
  const holes = CONTAINER_KINDS.includes(e.kind) ? holesOf(e, ctx.candidates, ctx.parents) : []
  return holes.length ? fillHoles(raw, holes) : raw
}

/**
 * 找一件在原画里的位置。container 为真时按容器比（挖掉子元素）；near 给了只在这块里找
 */
export function placePart(ctx: PlaceCtx, part: Img, o: { container?: boolean; near?: Box } = {}): Placement {
  const ar = part.width / part.height
  const thumb = small(part)
  const scored: { e: RestoreElement; score: number }[] = []
  for (const e of ctx.candidates) {
    if (o.near && !inside(center(e.box), o.near)) continue
    if (Math.abs(Math.log(ar / (e.box.w / e.box.h))) > 0.3) continue
    const isBox = CONTAINER_KINDS.includes(e.kind)
    // 容器的件只和容器的框比，图标只和非容器比：免得空格子对上格子里的图标
    if (!!o.container !== isBox && e.box.w * e.box.h > 64 * 64) continue
    scored.push({ e, score: partScore(thumb, small(targetOf(ctx, e))) })
  }
  scored.sort((a, b) => b.score - a.score)
  const best = scored[0]
  if (!best || best.score < PART_MIN_SCORE) {
    const rough = roughFind(ctx.art, part, o.near)
    if (rough && (!best || rough.score > best.score)) return { box: rough.box, score: rough.score, instances: [] }
    return best ? { box: best.e.box, score: best.score, instances: [] } : { score: 0, instances: [] }
  }
  // 重复的：大小差一成以内、分数和最好的差不到 0.15 的其余框
  const same = scored.filter(
    (s) =>
      s !== best &&
      s.score >= Math.max(PART_MIN_SCORE, best.score - 0.15) &&
      Math.abs(s.e.box.w / best.e.box.w - 1) < 0.1 &&
      Math.abs(s.e.box.h / best.e.box.h - 1) < 0.1,
  )
  const instances = same.map((s) => ({ x: Math.round(s.e.box.x), y: Math.round(s.e.box.y) }))
  return { box: best.e.box, score: round(best.score), instances, gap: gapOf([best.e.box, ...same.map((s) => s.e.box)]) }
}

const round = (v: number) => Math.round(v * 1000) / 1000

/** 重复的件横竖相邻的最小间距 */
function gapOf(list: Box[]): [number, number] | undefined {
  if (list.length < 2) return undefined
  const gx: number[] = []
  const gy: number[] = []
  for (const a of list)
    for (const b of list) {
      if (a === b) continue
      const sameRow = Math.abs(a.y - b.y) < a.h / 2
      const sameCol = Math.abs(a.x - b.x) < a.w / 2
      if (sameRow && b.x > a.x) gx.push(b.x - (a.x + a.w))
      if (sameCol && b.y > a.y) gy.push(b.y - (a.y + a.h))
    }
  const min = (v: number[]) => (v.length ? Math.round(Math.max(0, Math.min(...v))) : 0)
  return [min(gx), min(gy)]
}

/**
 * 粗找：原画缩到长边 256，件按十几种大小在上面滑，只比件不透明的像素（平均色差），
 * 最像的几个位置再回到原画大小用 partScore 打分
 */
function roughFind(art: Img, part: Img, near?: Box) {
  const k = 256 / Math.max(art.width, art.height)
  const A = resize(art, Math.max(8, Math.round(art.width * k)), Math.max(8, Math.round(art.height * k)))
  const area = near
    ? { x: near.x * k, y: near.y * k, w: near.w * k, h: near.h * k }
    : { x: 0, y: 0, w: A.width, h: A.height }
  const ar = part.width / part.height
  const tops: { x: number; y: number; w: number; h: number; d: number }[] = []
  for (let i = 0; i < 16; i++) {
    // 件的宽度占原画宽度 3%~100%，按对数均匀取
    const w = Math.round(A.width * Math.exp(Math.log(0.03) * (1 - i / 15)))
    const h = Math.round(w / ar)
    if (w < 4 || h < 4 || w > area.w + 1 || h > area.h + 1) continue
    const tw = Math.min(w, 24)
    const th = Math.max(2, Math.round((tw * h) / w))
    const tpl = resize(part, tw, th)
    for (let y = Math.floor(area.y); y + h <= area.y + area.h && y + h <= A.height; y += 2)
      for (let x = Math.floor(area.x); x + w <= area.x + area.w && x + w <= A.width; x += 2) {
        let d = 0
        let n = 0
        for (let j = 0; j < th; j++)
          for (let q = 0; q < tw; q++) {
            const t = (j * tw + q) * 4
            if (tpl.data[t + 3] < 128) continue
            const ax = x + Math.floor((q * w) / tw)
            const ay = y + Math.floor((j * h) / th)
            const a = (ay * A.width + ax) * 4
            d +=
              Math.abs(tpl.data[t] - A.data[a]) +
              Math.abs(tpl.data[t + 1] - A.data[a + 1]) +
              Math.abs(tpl.data[t + 2] - A.data[a + 2])
            n++
          }
        if (!n) continue
        tops.push({ x, y, w, h, d: d / n })
        if (tops.length > 40) {
          tops.sort((p, q) => p.d - q.d)
          tops.length = 8
        }
      }
  }
  tops.sort((p, q) => p.d - q.d)
  let best: { box: Box; score: number } | undefined
  for (const c of tops.slice(0, 8)) {
    const box = { x: Math.round(c.x / k), y: Math.round(c.y / k), w: Math.round(c.w / k), h: Math.round(c.h / k) }
    const score = partScore(small(part), small(crop(art, box.x, box.y, box.w, box.h)))
    if (!best || score > best.score) best = { box, score: round(score) }
  }
  return best
}
