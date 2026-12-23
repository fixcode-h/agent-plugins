import type { PhaseKey } from '../gt-rows/phases.ts'
import type { PhaseSum } from './last-run.ts'
/**
 * 流程图运行高亮的状态（定稿 9.2、效果图 6）：只由推送更新，不轮询。
 * - gt.flow（协议第 10 节「推送」）：节点进出、循环换轮、守护触发 / 结束、暂停 / 继续；
 * - gt.job：多带的 at（当前步骤）和 guards（{守护 id: 次数}，以它为准，角标数字照它画）。
 * 步骤按 id 记，没有 id 的按路径（和布局里的 stepKey 一样）。纯函数，单测在 run-state.test.ts
 */

export type StepRunStatus = 'running' | 'passed' | 'failed' | 'skipped' | 'already' | 'warned'

export interface StepRun {
  status: StepRunStatus
  /** 循环第几轮（从 1 数，界面直接显示） */
  iter?: number
  ms?: number
  /** 这次运行里进过这一步几次（循环里的步骤每轮 +1），节点右上角的次数角标照它画 */
  runs?: number
}

export interface FlowRunState {
  runId?: string
  /** 正在跑（含暂停中） */
  active: boolean
  paused: boolean
  /** 当前所在的步骤 */
  at?: string
  steps: Record<string, StepRun>
  /** 上次运行每段的小结（只在没在跑时由编辑页叠上，段起点胶囊上画；全面审视 U3） */
  phases?: Partial<Record<PhaseKey, PhaseSum>>
  /** 每条守护这次运行里触发了几次 */
  guards: Record<string, number>
  /** 正在处理的守护 */
  guardActive?: string
  /** 暂停时此刻的变量 */
  vars?: Record<string, unknown>
}

export interface GtFlowEvent {
  runId?: string
  phase: 'enter' | 'leave' | 'iter' | 'guard' | 'guardEnd' | 'pause' | 'resume' | string
  id?: string
  path?: string
  status?: string
  iter?: number
  guard?: string
  ms?: number
  /** 叶子结束时（GameTest 2.15.0）：起步前因为步间隔、UI 操作间隔等了多久 */
  waitMs?: number
  vars?: Record<string, unknown>
  /** 子脚本里的步骤（GameTest 2.8.0）：外层到内层每个 call 步骤的 key，这一步的 id / path 是子脚本里的 */
  calls?: string[]
  /** 子脚本里的、自动插的步骤进入时带上这一步的字段（GameTest 2.15.2）：打开的脚本里查不到它，名字照它生成 */
  step?: Record<string, unknown>
}

export const emptyRun = (): FlowRunState => ({ active: false, paused: false, steps: {}, guards: {} })

const keyOf = (e: { id?: string; path?: string }) => e.id || e.path || ''

const DONE = new Set<string>(['passed', 'failed', 'skipped', 'already', 'warned'])

export function applyFlowEvent(s: FlowRunState, e: GtFlowEvent): FlowRunState {
  // 新的一次运行：上一次的高亮、计数都清掉
  const base = e.runId && e.runId !== s.runId ? { ...emptyRun(), runId: e.runId } : s
  // 子脚本里的步骤：id / path 是子脚本的，和这个脚本的步骤可能重名，不记进 steps；
  // 「跑到哪」记成这个脚本里那个 call 步骤（它自己的进出照常推），画布高亮、跟随都停在它上面
  const call = e.calls?.find((c) => typeof c === 'string' && c)
  if (call) {
    if (e.phase !== 'enter' && e.phase !== 'pause') return base
    return { ...base, active: true, at: call, ...(e.phase === 'pause' ? { paused: true, vars: e.vars } : {}) }
  }
  const key = keyOf(e)
  const put = (patch: Partial<StepRun>) =>
    key ? { ...base.steps, [key]: { ...(base.steps[key] ?? { status: 'running' as const }), ...patch } } : base.steps
  switch (e.phase) {
    case 'enter':
      // 再次进入（下一轮循环）从头记：上一轮的耗时、轮次不留，只累计进过几次
      return {
        ...base,
        active: true,
        at: key || base.at,
        steps: key
          ? { ...base.steps, [key]: { status: 'running', runs: (base.steps[key]?.runs ?? 0) + 1 } }
          : base.steps,
      }
    case 'leave': {
      const status = (DONE.has(e.status ?? '') ? e.status : 'passed') as StepRunStatus
      return { ...base, active: true, steps: put({ status, ms: e.ms }) }
    }
    case 'iter':
      return { ...base, active: true, steps: put({ status: 'running', iter: e.iter }) }
    case 'guard': {
      const g = e.guard ?? key
      return g
        ? { ...base, active: true, guardActive: g, guards: { ...base.guards, [g]: (base.guards[g] ?? 0) + 1 } }
        : base
    }
    case 'guardEnd':
      return { ...base, guardActive: undefined }
    case 'pause':
      return { ...base, active: true, paused: true, at: key || base.at, vars: e.vars }
    case 'resume':
      return { ...base, paused: false, vars: undefined }
    default:
      return base
  }
}

/** gt.job 里流程图用到的几项（gt-run/types.ts 的 GtJob 多带的 at、guards，协议第 10 节） */
export interface GtJobFlowPart {
  runId?: string
  busy?: boolean
  at?: string
  guards?: Record<string, number>
}

/** gt.job 推送：守护次数以它为准（gt.flow 漏了一条也能对上）；跑完了收起运行态，但留着每步的结果和次数 */
export function applyJob(s: FlowRunState, j: GtJobFlowPart): FlowRunState {
  const base = j.runId && j.runId !== s.runId ? { ...emptyRun(), runId: j.runId } : s
  const busy = !!j.busy
  return {
    ...base,
    active: busy,
    paused: busy && base.paused,
    at: busy ? (j.at ?? base.at) : undefined,
    guards: j.guards ? { ...j.guards } : base.guards,
    guardActive: busy ? base.guardActive : undefined,
  }
}

/**
 * 推送断过又连上：漏掉的节点进出补不回来，但跑没跑完、跑到哪、停没停要对上，不然画布一直显示断开前那一步「在跑」。
 * job 是现取的 gt.job（推送的 gt.job 不看停没停，靠 gt.flow 的 pause / resume，这里漏掉了，按 status 补）
 */
export function catchUpRun(s: FlowRunState, job: GtJobFlowPart & { status?: string }): FlowRunState {
  const next = applyJob(s, job)
  const paused = next.active && job.status === 'paused'
  // 还停在原来那一步，变量照旧
  if (next.active && next.at === s.at) return { ...next, paused, vars: paused && s.paused ? next.vars : undefined }
  // 跑完了或换了地方：变量清掉，调试页会重新问一次；还标着在跑的步骤漏了「离开」，不知道结果，去掉高亮，
  // 不然画布上一直有个早就过去的步骤在转。外层还开着的循环也会一起去掉，下一轮的推送会补上
  const steps = Object.fromEntries(Object.entries(next.steps).filter(([, v]) => v.status !== 'running'))
  return { ...next, paused, vars: undefined, steps }
}

/** 守护栏标题上的总次数 */
export const guardTotal = (s: FlowRunState) => Object.values(s.guards).reduce((n, v) => n + (v > 0 ? v : 0), 0)
