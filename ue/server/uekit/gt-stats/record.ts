import type { GtAgentEvent } from '../../../shared/gt-stats/overview.ts'
import { addEvent } from './events.ts'

/**
 * ue_gametest 调用 → Agent 指标（A7）。只看工具返回的结构，不看模型说了什么：
 * validate 的 errors[].code、run 起没起来、job / report 的结论（succeeded、outcome、包 C 的失败归类 category）
 */
type R = Record<string, unknown>

const scenarioOf = (a: R) =>
  typeof a.scenario === 'string' && a.scenario ? a.scenario.replace(/\\/g, '/').replace(/\.json$/i, '') + '.json' : undefined

/** 同一次 run 的结论只记一次（Agent 会对同一个 runId 反复 job、report） */
const seen = new Map<string, Set<string>>()

export function recordValidate(project: string, a: R, r: R) {
  const errors = Array.isArray(r.errors) ? (r.errors as { code?: unknown; message?: unknown }[]) : []
  const codes: string[] = []
  const msgs: Record<string, string> = {}
  for (const e of errors) {
    if (typeof e?.code !== 'string') continue
    codes.push(e.code)
    if (typeof e.message === 'string') msgs[e.code] = e.message.slice(0, 160)
  }
  const s = scenarioOf(a)
  void addEvent(project, { t: 'v', at: Date.now(), ...(s ? { s } : {}), codes, ...(codes.length ? { msgs } : {}) })
}

export function recordRun(project: string, a: R, r: R) {
  // 没起来的（忙、参数错）不算一次运行；批量和按表跑不算 Agent 写某一份脚本的回合
  if (r.error || typeof r.runId !== 'string') return
  const s = scenarioOf(a) ?? (typeof r.scenario === 'string' ? r.scenario : undefined)
  void addEvent(project, { t: 'r', at: Date.now(), ...(s ? { s } : {}) })
}

/** job / report 的返回：跑完有结论时记通过或失败（前置不满足、游戏被停止不是脚本的结论，不记） */
export function recordVerdict(project: string, r: R) {
  const runId = typeof r.runId === 'string' ? r.runId : undefined
  if (r.offline === true) return
  if (!runId || r.finished === false || r.busy === true || r.status === 'running' || r.status === 'paused') return
  if (r.succeeded === undefined && r.outcome === undefined) return
  if (r.outcome === 'blocked' || r.outcome === 'aborted') return
  const done = seen.get(project) ?? new Set<string>()
  if (done.has(runId)) return
  done.add(runId)
  if (done.size > 500) done.delete(done.values().next().value as string)
  seen.set(project, done)
  const s = typeof r.scenario === 'string' && r.scenario ? r.scenario : undefined
  const e: GtAgentEvent =
    r.succeeded === true
      ? { t: 'p', at: Date.now(), runId, ...(s ? { s } : {}) }
      : { t: 'f', at: Date.now(), runId, ...(s ? { s } : {}), ...(categoryOf(r) ? { c: categoryOf(r) } : {}) }
  void addEvent(project, e)
}

/** 包 C 的失败归类：报告顶层或失败那一步上的 category */
function categoryOf(r: R): string | undefined {
  if (typeof r.category === 'string') return r.category
  const steps = Array.isArray(r.steps) ? (r.steps as R[]) : []
  const f = steps.find((x) => x?.status === 'failed' && typeof x.category === 'string')
  return f ? String(f.category) : undefined
}
