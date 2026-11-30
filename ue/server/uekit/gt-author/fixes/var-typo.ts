import { scriptNames } from '../../../../shared/gt-script/index.ts'
import type { Fixer } from './types.ts'
import { CHILD_SLOTS, closest, isObj, stepOf } from './util.ts'

/** 把这一步自己字段里的 $旧名 换成 $新名（不进子步骤），返回换了几处 */
function rename(v: unknown, re: RegExp, to: string, top = true): { v: unknown; n: number } {
  if (typeof v === 'string') {
    let n = 0
    const out = v.replace(re, () => {
      n++
      return `$${to}`
    })
    return { v: out, n }
  }
  if (Array.isArray(v)) {
    let n = 0
    v.forEach((x, i) => {
      const r = rename(x, re, to, false)
      if (r.n) v[i] = r.v
      n += r.n
    })
    return { v, n }
  }
  if (!isObj(v)) return { v, n: 0 }
  let n = 0
  for (const [k, x] of Object.entries(v)) {
    if (top && CHILD_SLOTS.has(k)) continue
    const r = rename(x, re, to, false)
    if (r.n) v[k] = r.v
    n += r.n
  }
  return { v, n }
}

/** $变量 拼错：和场景里已有的名字（参数、变量、set、saveAs、循环条目）只差一两个字时换成它；没有像的不改（不替 Agent 声明变量） */
export const varTypo: Fixer = {
  name: 'var-typo',
  codes: ['var_undefined'],
  fix({ doc }, issue) {
    const name = /\$([\w一-鿿]+)/.exec(issue.message)?.[1]
    const step = stepOf(doc, issue)
    if (!name || !step) return []
    const to = closest(
      name,
      scriptNames(doc).map((x) => x.name),
    )
    if (!to) return []
    const re = new RegExp(`\\$${name}(?![\\w一-鿿])`, 'g')
    if (!rename(step, re, to).n) return []
    return [
      { ...(issue.id ? { id: issue.id } : {}), path: issue.path, code: issue.code, from: `$${name}`, to: `$${to}` },
    ]
  },
}
