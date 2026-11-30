import { findPath, getAt, type GtPath, type GtScript } from '../../../../shared/gt-script/index.ts'

type Obj = Record<string, unknown>
export const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v)

/** 步骤里放子步骤的字段：改一步自己的字段时不进去（那是别的步骤） */
export const CHILD_SLOTS = new Set(['do', 'then', 'else', 'elif', 'guards', 'hooks', 'run'])

/** 校验结果里的路径（steps.3.cond.prop）→ 路径数组，数字段当下标 */
export const parsePath = (p: string): GtPath => (p ? p.split('.').map((x) => (/^\d+$/.test(x) ? Number(x) : x)) : [])

/** 编辑距离（只比短名字：字段名、变量名），差得多时提前返回 max + 1 */
export function distance(a: string, b: string, max = 3): number {
  if (Math.abs(a.length - b.length) > max) return max + 1
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const cur = [i]
    for (let j = 1; j <= b.length; j++)
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
    prev = cur
  }
  return prev[b.length]
}

/**
 * 最像的那个名字：只差大小写的先认；否则编辑距离不超过 2（短名字 1），最近的两个打平就不猜。
 * 也认「少写了单位后缀」（timeout → timeoutMs）：名字是候选的前缀、只差 2–3 个字
 */
export function closest(name: string, pool: string[]): string | undefined {
  const low = name.toLowerCase()
  const same = pool.filter((p) => p.toLowerCase() === low && p !== name)
  if (same.length === 1) return same[0]
  const limit = name.length <= 4 ? 1 : 2
  const scored = pool
    .filter((p) => p !== name)
    .map((p) => {
      const pl = p.toLowerCase()
      const prefix = low.length >= 5 && pl.startsWith(low) && pl.length - low.length <= 3
      return { p, d: prefix ? 1 : distance(low, pl, limit) }
    })
    .filter((x) => x.d <= limit)
    .sort((a, b) => a.d - b.d)
  if (!scored.length || (scored[1] && scored[1].d === scored[0].d)) return undefined
  return scored[0].p
}

/** 问题落在哪一步：按 id 找，找不到按路径往上找最近的步骤（带 action 的对象） */
export function stepOf(doc: GtScript, issue: { id?: string; path: string }): Obj | undefined {
  if (issue.id) {
    const p = findPath(doc, issue.id)
    const s = p && getAt(doc, p)
    if (isObj(s)) return s
  }
  const path = parsePath(issue.path)
  for (let n = path.length; n > 0; n--) {
    const v = getAt(doc, path.slice(0, n))
    if (isObj(v) && typeof v.action === 'string') return v
  }
  return undefined
}

/** 改路径上的值（父节点不在就不改） */
export function setAt(doc: GtScript, path: GtPath, value: unknown): boolean {
  if (!path.length) return false
  const parent = getAt(doc, path.slice(0, -1))
  const key = path[path.length - 1]
  if (Array.isArray(parent) && typeof key === 'number') parent[key] = value
  else if (isObj(parent) && typeof key === 'string') parent[key] = value
  else return false
  return true
}

/** 改对象的键名，保持字段顺序 */
export function renameKey(o: Obj, from: string, to: string) {
  const entries = Object.entries(o).map(([k, v]) => [k === from ? to : k, v] as const)
  for (const k of Object.keys(o)) Reflect.deleteProperty(o, k)
  for (const [k, v] of entries) o[k] = v
}

/** 深度找第一个含某个键的对象（从一步出发，不进子步骤） */
export function findOwner(v: unknown, key: string, top = true): Obj | undefined {
  if (Array.isArray(v)) {
    for (const x of v) {
      const r = findOwner(x, key, false)
      if (r) return r
    }
    return undefined
  }
  if (!isObj(v)) return undefined
  if (key in v) return v
  for (const [k, x] of Object.entries(v)) {
    if (top && CHILD_SLOTS.has(k)) continue
    const r = findOwner(x, key, false)
    if (r) return r
  }
  return undefined
}
