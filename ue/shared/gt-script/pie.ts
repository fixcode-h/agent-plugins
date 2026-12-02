import { blockOf } from './blocks/index.ts'
import type { GtScript } from './types.ts'
import { allSteps } from './walk.ts'

/**
 * 这份脚本要不要 GameTest 管游戏（GameTest 2.10.0 的脚本顶层 `pie`）：和 UE 里 GameTestPiePlan::Resolve 同一套判断，
 * 编辑页预备段顶上那行「游戏」按它写。auto = 预备段最前面自动确保游戏在跑；manual = 脚本自己写了 pie.start / level.load；
 * none = 只有 editor.* 动作，不要游戏世界
 */
export type PieMode = 'auto' | 'manual' | 'none'

export interface PieInfo {
  mode: PieMode
  /** 为什么是这个 mode（脚本写了 / 自动判断出来的） */
  explicit: boolean
  map?: string
  fresh?: string
}

const MODES = new Set<PieMode>(['auto', 'manual', 'none'])

export function pieOf(doc: GtScript): PieInfo {
  const raw = doc.pie
  const obj = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : undefined
  const extra = {
    ...(typeof obj?.map === 'string' && obj.map && { map: obj.map }),
    ...(typeof obj?.fresh === 'string' && obj.fresh && { fresh: obj.fresh }),
  }
  const said = typeof raw === 'string' ? raw : obj?.mode
  if (typeof said === 'string' && MODES.has(said as PieMode)) return { mode: said as PieMode, explicit: true, ...extra }
  // 没明说：块本身不算（只看里面的动作），停用的步骤不算
  const actions = new Set(
    allSteps(doc)
      .map((e) => e.step)
      .filter((s) => s.enabled !== false && !blockOf(s.action)?.slots)
      .map((s) => s.action),
  )
  if (actions.has('pie.start') || actions.has('level.load')) return { mode: 'manual', explicit: false, ...extra }
  const list = [...actions]
  if (list.some((a) => a.startsWith('editor.')) && list.every((a) => a.startsWith('editor.') || a === 'mark'))
    return { mode: 'none', explicit: false, ...extra }
  return { mode: 'auto', explicit: false, ...extra }
}

/**
 * 设脚本的测试地图（顶层 `pie.map`，GameTest 2.18.0 跑之前编辑器开的不是这张图就自动打开）：
 * 写 `"pie": "auto"` / 没写的变成对象，manual / none 留在对象的 mode 里；清空地图时对象只剩 mode 就退回字符串写法，什么都不剩就删掉 pie
 */
export function withPieMap(doc: GtScript, map: string): GtScript {
  const raw = doc.pie
  const obj: Record<string, unknown> =
    raw && typeof raw === 'object' && !Array.isArray(raw)
      ? { ...(raw as Record<string, unknown>) }
      : typeof raw === 'string' && raw !== 'auto'
        ? { mode: raw }
        : {}
  const v = map.trim()
  if (v) obj.map = v
  else delete obj.map
  const out: GtScript = { ...doc }
  const keys = Object.keys(obj)
  if (!keys.length || (keys.length === 1 && obj.mode === 'auto')) delete out.pie
  else if (keys.length === 1 && typeof obj.mode === 'string') out.pie = obj.mode
  else out.pie = obj
  return out
}
