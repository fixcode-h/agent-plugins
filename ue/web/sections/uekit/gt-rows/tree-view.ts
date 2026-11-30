/**
 * 报告里分级后的行（callTree 的输出）怎么显示：哪些块能折叠、默认收哪些、「只看失败」留哪些行、失败的步骤在哪段哪个块里。
 * 对话卡片和 GameTest 页的报告共用，不依赖 React，单测直接跑（tree-view.test.ts）。
 * 用户 2026-11-30 定：失败的步骤放最上面能定位，通过的段和块默认收起，树形缩进、步骤之间用线分开
 */
import type { TreeRow } from './phases.ts'

/** 行里用到的记录字段 */
export interface ViewStep {
  status: string
  warn?: boolean
  block?: boolean
  path?: string
  durationMs?: number
}

/** 每一行的直接子行有几行（块、调用下面缩进挂着的那些） */
export function childCounts<S>(rows: TreeRow<S>[]): number[] {
  return rows.map((r, i) => {
    let n = 0
    for (let j = i + 1; j < rows.length && rows[j].depth > r.depth; j++) if (rows[j].depth === r.depth + 1) n++
    return n
  })
}

/** 第 i 行的上级行（由外到内的下标） */
export function ancestorsOf<S>(rows: TreeRow<S>[], i: number): number[] {
  const out: number[] = []
  let d = rows[i].depth
  for (let j = i - 1; j >= 0 && d > 0; j--)
    if (rows[j].depth < d) {
      out.unshift(j)
      d = rows[j].depth
    }
  return out
}

/** 第 i 行下面（不含自己）所有子孙行的下标 */
function descendants<S>(rows: TreeRow<S>[], i: number): number[] {
  const out: number[] = []
  for (let j = i + 1; j < rows.length && rows[j].depth > rows[i].depth; j++) out.push(j)
  return out
}

/**
 * 要列在「失败的 N 步」里的行：失败了、而且下面没有更具体的失败步骤（块失败是因为里面某一步失败，列那一步；
 * 循环转满次数这类块自己失败的，列块）
 */
export function failedLeaves<S>(rows: TreeRow<S>[], bad: (s: S) => boolean): number[] {
  return rows
    .map((r, i) => i)
    .filter((i) => {
      const s = rows[i].step
      return !!s && bad(s) && !descendants(rows, i).some((j) => !!rows[j].step && bad(rows[j].step as S))
    })
}

/** 默认收起的块：下面有子行、而且子孙里没有失败的（有失败的块展开，失败的步骤直接看得到） */
export function defaultCollapsed<S>(rows: TreeRow<S>[], bad: (s: S) => boolean): Set<number> {
  const kids = childCounts(rows)
  const out = new Set<number>()
  rows.forEach((_, i) => {
    if (!kids[i]) return
    const hit = [i, ...descendants(rows, i)].some((j) => !!rows[j].step && bad(rows[j].step as S))
    if (!hit) out.add(i)
  })
  return out
}

/**
 * 要显示的行：收起的块里的行不显示；onlyBad 时只留失败的行和它们的上级块（长脚本里只看出问题的地方）
 */
export function visibleRows<S>(
  rows: TreeRow<S>[],
  collapsed: ReadonlySet<number>,
  onlyBad?: (s: S) => boolean,
): number[] {
  let keep: Set<number> | undefined
  if (onlyBad) {
    keep = new Set()
    rows.forEach((r, i) => {
      if (!r.step || !onlyBad(r.step)) return
      keep!.add(i)
      for (const a of ancestorsOf(rows, i)) keep!.add(a)
    })
  }
  const out: number[] = []
  let hideBelow = Infinity
  rows.forEach((r, i) => {
    if (r.depth > hideBelow) return
    hideBelow = Infinity
    if (keep && !keep.has(i)) return
    out.push(i)
    // 只看失败时失败的块照样展开（它下面就是要看的那一步）
    if (collapsed.has(i) && !keep) hideBelow = r.depth
  })
  return out
}

/** 顶层这几步一共用了多久（块那一行的用时已经含了块里的步骤，所以只加第 0 层） */
export function topDuration<S extends ViewStep>(rows: TreeRow<S>[]): number | undefined {
  const top = rows.filter((r) => r.depth === 0 && r.step?.durationMs !== undefined)
  return top.length ? top.reduce((a, r) => a + (r.step?.durationMs ?? 0), 0) : undefined
}

/** 行右边的用时：10ms 以下不写（大多是瞬间完成的判断、记录，满屏 0ms 只是噪音），1 分钟以上写 m:ss */
export function durText(n?: number): string {
  if (n === undefined || n < 10) return ''
  if (n >= 60000) {
    const s = Math.round(n / 1000)
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
  }
  return n >= 1000 ? `${(n / 1000).toFixed(1)}s` : `${Math.round(n)}ms`
}

/** GameTest 自己加的步骤（确保游戏在跑）的说明去掉「（已完成，用时 0 ms）」：左边的勾、右边的用时已经说了 */
export const autoNote = (message?: string) => (message ?? '').replace(/\s*[（(]已完成[^）)]*[）)]\s*$/, '').trim()
