import type { Annotation, ConceptState } from '../design.ts'

/**
 * 原画阶段「直接出图」：用户的话不经设计 AI，直接交给生图出 / 改原画（对话框切「直出」时这样走，快；用户 2026-12-03 改回默认先交给设计 AI）。
 * 这里只算这一次要出什么：没有原画或点了「再出几张」就照这句话出新的一组；
 * 已经在看某张原画就在它的基础上改，图上的标注换成相对坐标的局部意见（GPT 生图在原图所在的对话里局部改）
 */

/** 一处局部意见：x、y 是图上的相对坐标（0–1，左上角 0,0），和面板生图接口 ImageEditRequest.regions 一致 */
export interface EditRegion {
  x: number
  y: number
  note: string
}

export interface DirectPlan {
  prompt: string
  count: number
  /** 在哪张原画的基础上改；不写就是出新的 */
  base?: string
  /** 基于原画改时图上的标注（没有就是整体按这句话改） */
  regions: EditRegion[]
}

const KIND_EN: Record<Annotation['kind'], string> = {
  change: 'Change',
  add: 'Add',
  remove: 'Remove',
  keep: 'Keep unchanged',
}

const clamp01 = (v: number) => Math.min(1, Math.max(0, v))

/**
 * 标注落在图上哪一点：框选、蒙版取中心，箭头取指向的那一点，打点就是那一点，画笔取笔画的外框中心。
 * points 是原画像素（标注层按原画尺寸记坐标）
 */
export function markPoint(a: Annotation, size: { width: number; height: number }) {
  const p = a.points
  let x = 0
  let y = 0
  if (a.shape === 'rect' || a.shape === 'mask') {
    x = (p[0] ?? 0) + (p[2] ?? 0) / 2
    y = (p[1] ?? 0) + (p[3] ?? 0) / 2
  } else if (a.shape === 'arrow') {
    x = p[2] ?? p[0] ?? 0
    y = p[3] ?? p[1] ?? 0
  } else if (a.shape === 'pin') {
    x = p[0] ?? 0
    y = p[1] ?? 0
  } else {
    const xs = p.filter((_, i) => i % 2 === 0)
    const ys = p.filter((_, i) => i % 2 === 1)
    x = xs.length ? (Math.min(...xs) + Math.max(...xs)) / 2 : 0
    y = ys.length ? (Math.min(...ys) + Math.max(...ys)) / 2 : 0
  }
  const W = a.space?.X || size.width || 1
  const H = a.space?.Y || size.height || 1
  return { x: Math.round(clamp01(x / W) * 1000) / 1000, y: Math.round(clamp01(y / H) * 1000) / 1000 }
}

/** 标注换成局部意见：没写意见的按类型给一句（「这里删掉」也是意见） */
export function editRegions(marks: Annotation[], size: { width: number; height: number }): EditRegion[] {
  return marks.map((a) => ({
    ...markPoint(a, size),
    note: a.note.trim() ? `${KIND_EN[a.kind]}: ${a.note.trim()}` : `${KIND_EN[a.kind]} this part`,
  }))
}

/** 生图方式不支持局部改时，把局部意见写进整张改图的描述里 */
export function regionsText(list: EditRegion[]) {
  if (!list.length) return ''
  return [
    'Only change these spots (positions are percentages of the image width and height from the top-left), keep everything else exactly as it is:',
    ...list.map((r) => `- at (${Math.round(r.x * 100)}%, ${Math.round(r.y * 100)}%): ${r.note}`),
  ].join('\n')
}

/**
 * 这一次直接出图出什么：fresh（「再出几张」）或还没有原画时出新的一组；否则在正在看的那张上改，一次出一张
 */
export function directPlan(
  c: ConceptState,
  o: { text: string; count: number; marks: Annotation[]; fresh?: boolean },
): DirectPlan {
  const cur = c.images.find((i) => i.id === c.selected) ?? c.images.at(-1)
  if (!cur || o.fresh) return { prompt: o.text, count: o.count, regions: [] }
  const marks = o.marks.filter((a) => a.target === `concept:${cur.id}`)
  return { prompt: o.text, count: 1, base: cur.id, regions: editRegions(marks, cur) }
}
