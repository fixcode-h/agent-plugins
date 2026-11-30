import { getAt, type GtPath, type GtScript, type GtStep } from '../../../../../shared/gt-script/index.ts'
import { bpKey, findStep, scopeOfSlot } from './graph.ts'

/**
 * 运行时「跑到哪」在画布上的位置（用户 2026-11-30：连线流动看出跑到哪、跟随模式视口跟着执行节点）。
 * 推送里的 at 是正在跑的那一步的 key（步骤 id，没有 id 是路径），它可能在某个子图（段）里面，
 * 这一层画布上只看得到包着它的那个子图节点。纯函数，单测在 follow.test.ts
 */

/** 这一步现在的路径（没连上的串里的不算：它们不会跑） */
export const stepPath = (doc: GtScript, key: string): GtPath | undefined =>
  key ? findStep(doc, (raw, p) => bpKey(raw, p) === key) : undefined

/**
 * 这一层画布上代表「跑到哪」的节点：at 自己在这一层就是它，否则往外找包着它的那个块（子图节点）。
 * has 判断一个 key 在不在这一层画布上；都不在（在别的层、或脚本改过找不到）返回 undefined
 */
export function visibleAt(doc: GtScript, at: string | undefined, has: (key: string) => boolean): string | undefined {
  if (!at) return undefined
  if (has(at)) return at
  const path = stepPath(doc, at)
  if (!path) return undefined
  for (let n = path.length - 1; n > 0; n--) {
    if (typeof path[n] !== 'number') continue
    const p = path.slice(0, n + 1)
    const v = getAt(doc, p) as GtStep | undefined
    if (!v || typeof v !== 'object') continue
    const k = bpKey(v, p)
    if (has(k)) return k
  }
  return undefined
}

/** 跟随时该看哪一层：at 所在的子图（段）的 key，最外层是 ''；找不到 at 返回 undefined（不动） */
export function scopeOfStep(doc: GtScript, at: string | undefined): string | undefined {
  const path = at ? stepPath(doc, at) : undefined
  return path ? scopeOfSlot(doc, path.slice(0, -1)) : undefined
}
