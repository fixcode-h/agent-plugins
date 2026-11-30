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
