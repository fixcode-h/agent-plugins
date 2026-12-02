import type { ArrivalItem, ArrivalState } from '../../../sdk/server.ts'
import { t } from '../util.ts'

/** 到达判断的纯换算（arrival.ts 的一部分，拆出来单测不拉桥接和面板模块）：until 的条件、gt.resolve 的结果 → 卡片上的几行 */

export interface Cond {
  label: string
  cond: unknown
}

/** all 里每条可以直接是条件，也可以写成 {label, cond} 给卡片一个好认的名字 */
export function condsOf(all: unknown): Cond[] {
  return (Array.isArray(all) ? all : []).slice(0, 12).map((x, i) => {
    const o = (x ?? {}) as Record<string, unknown>
    if (o.cond !== undefined)
      return { label: typeof o.label === 'string' && o.label ? o.label : brief(o.cond, i), cond: o.cond }
    return { label: brief(x, i), cond: x }
  })
}

const brief = (x: unknown, i: number) => {
  const s = JSON.stringify(x) ?? ''
  return s.length > 80 ? `${t('条件 {n}', { n: i + 1 })} ${s.slice(0, 70)}…` : s || t('条件 {n}', { n: i + 1 })
}

export interface Resolved {
  map?: string
  conds?: { id: string; holds: boolean; parts?: { path?: string; holds?: boolean; actual?: unknown }[] }[]
  error?: string
}

/** 一次 gt.resolve 的结果（或报错）换算成卡片上的几行 */
export function arrivalState(
  until: { map?: string; pie?: boolean },
  conds: Cond[],
  r: Resolved,
): Omit<ArrivalState, 'error'> {
  const items: ArrivalItem[] = []
  const noWorld = !!r.error
  // 没有游戏世界时 gt.resolve 直接报错：要 PIE 的那条和所有条件都算没成立，原因写在 actual 里
  const why = noWorld ? (r.error ?? '').slice(0, 120) : ''
  if (until.pie)
    items.push({ label: t('在 PIE / 游戏里'), ok: !noWorld, ...(noWorld ? { actual: t('没有游戏世界') } : {}) })
  if (until.map) {
    const map = r.map ?? ''
    const ok = !!map && map.toLowerCase().includes(until.map.toLowerCase())
    items.push({ label: t('地图含 {map}', { map: until.map }), ok, ...(map || why ? { actual: map || why } : {}) })
  }
  conds.forEach((cd, i) => {
    const got = r.conds?.find((x) => x.id === `c${i}`)
    const miss = (got?.parts ?? [])
      .filter((p) => !p.holds)
      .map((p) => `${p.path ?? ''}=${typeof p.actual === 'string' ? p.actual : JSON.stringify(p.actual ?? null)}`)
      .join('；')
    items.push({
      label: cd.label,
      ok: !!got?.holds,
      ...(noWorld ? { actual: t('没有游戏世界') } : miss ? { actual: miss.slice(0, 200) } : {}),
    })
  })
  const arrived = items.length > 0 && items.every((x) => x.ok)
  return {
    items,
    arrived,
    ...(arrived ? { snapshot: { map: r.map ?? '', conds: r.conds ?? [], at: new Date().toISOString() } } : {}),
  }
}
