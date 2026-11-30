/**
 * 和上次通过对比（全面审视 T3）：这次失败了，上次通过的那次同一步是什么样——那时通过、用了多久，
 * 这次从哪一步开始不一样。按步骤 id 对（没有 id 的按段和序号），只比主流程里列出来的步骤（块那一行、循环里的重复不算）。
 * 纯函数，报告页的「和上次通过对比」调它
 */

export interface CmpStep {
  id?: string
  path?: string
  index?: number
  setup?: boolean
  teardown?: boolean
  status?: string
  durationMs?: number
  warn?: boolean
  superseded?: boolean
  block?: boolean
  iter?: number
  title?: string
  note?: string
  action?: string
  message?: string
}

export interface CmpRow {
  key: string
  name: string
  now?: CmpStep
  last?: CmpStep
  /** 这一步的变化：这次失败上次通过、上次没有这一步、用时明显变长（≥2 倍且多 1 秒） */
  change: 'failed' | 'new' | 'missing' | 'slower' | 'same'
}

export interface CmpResult {
  /** 第一个不一样的步骤（这次失败、上次没有、上次有这次没跑到） */
  firstDiff?: CmpRow
  /** 有变化的行（按这次的顺序，最多 limit 条） */
  rows: CmpRow[]
  /** 两次都有的步骤数 */
  shared: number
}

const keyOf = (s: CmpStep) =>
  s.id || `${s.setup ? 'setup' : s.teardown ? 'teardown' : 'steps'}:${s.path ?? s.index ?? ''}`
const nameOf = (s: CmpStep) => s.title || s.note || s.action || s.id || ''
/** 只比列出来的步骤：块那一行、循环第二轮之后的重复、被现场重试取代的不算 */
const listed = (list: CmpStep[]) => {
  const seen = new Map<string, CmpStep>()
  for (const s of list) {
    if (s.block || s.superseded || String(s.path ?? '').endsWith('#hooks')) continue
    const k = keyOf(s)
    // 同一步跑了几遍（循环）：留最后一遍，失败那遍在最后
    seen.set(k, s)
  }
  return seen
}

export function compareLast(now: CmpStep[], last: CmpStep[], limit = 8): CmpResult {
  const a = listed(now)
  const b = listed(last)
  const rows: CmpRow[] = []
  let shared = 0
  for (const [key, s] of a) {
    const prev = b.get(key)
    if (prev) shared++
    const bad = s.status === 'failed' && !s.warn
    const slow =
      !!prev &&
      (s.durationMs ?? 0) >= 2 * (prev.durationMs ?? 0) &&
      (s.durationMs ?? 0) - (prev.durationMs ?? 0) >= 1000
    const change: CmpRow['change'] = !prev
      ? 'new'
      : bad && prev.status !== 'failed'
        ? 'failed'
        : slow
          ? 'slower'
          : 'same'
    rows.push({ key, name: nameOf(s), now: s, last: prev, change })
  }
  // 上次有、这次没跑到的（失败后跳过的不算：失败那一步已经说明了）
  const failedNow = [...a.values()].some((s) => s.status === 'failed' && !s.warn)
  if (!failedNow)
    for (const [key, s] of b) if (!a.has(key)) rows.push({ key, name: nameOf(s), last: s, change: 'missing' })
  const changed = rows.filter((r) => r.change !== 'same')
  return {
    firstDiff: changed.find((r) => r.change !== 'slower') ?? changed[0],
    rows: changed.slice(0, limit),
    shared,
  }
}
