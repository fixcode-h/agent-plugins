import { op, ppost } from '../../../api.ts'
import type { GtBatch } from '../GtBatch.tsx'
import type { GtStep, StepDef } from './step-parts.tsx'
import type { PhaseCounts } from '../gt-rows/phases.ts'

/**
 * GameTest 运行相关的数据形状（gt.job、gt.runs、场景文件）和读报告。
 * 原来写在运行结果页 GtRun.tsx 里；那一页取消、功能并进整页编辑器后（设计稿 designs/GameTest整页编辑器与蓝图画布-设计稿.md），挪到这里共用
 */
export type { GtStep } from './step-parts.tsx'

export interface GtJob {
  runId?: string
  name?: string
  status: string
  busy: boolean
  total: number
  planned?: number
  failed: number
  steps: GtStep[]
  /** 结论（GameTest 2.8.0）：blocked = 预备没通过（前置不满足）；aborted = 游戏中途被停（2.10.0），都不算测试失败 */
  outcome?: 'passed' | 'failed' | 'flaky' | 'blocked' | 'aborted'
  /** 人按了停止（GameTest 2.21.0，outcome 仍是 aborted）：画成「已停止」 */
  cancelled?: boolean
  blockedStep?: string
  blockedReason?: string
  abortedReason?: string
  /** 预备段「确保游戏在跑」做了什么（GameTest 2.10.0） */
  pie?: GtPieInfo
  /** 正在跑哪段、每段的进度（GameTest 2.8.0） */
  phase?: string
  phases?: PhaseCounts['phases']
  /** 批量运行（GameTest 1.2）：两个场景之间 busy 也是 true */
  batch?: GtBatch
  /** 此刻的游戏（GameTest 2.10.0，gt.job 和它的推送现取） */
  game?: GtGameNow
  /** 正在跑的那一步（GameTest 2.16.0，跑着时才有）：卡片标出「正在跑」的那一行 */
  current?: GtCurrentStep
}

/** gt.job 的 current：这一步的字段（不含数组）和外面开着的块、调用（外到内） */
export interface GtCurrentStep {
  key: string
  id?: string
  path?: string
  block?: boolean
  calls?: string[]
  setup?: boolean
  teardown?: boolean
  step?: Record<string, unknown>
  stack?: { key: string; path?: string; step?: Record<string, unknown> }[]
}

/** 此刻的游戏：在不在跑、哪张图、什么时候开的、编译 / 导表是不是比它新（stale 时下次「确保游戏在跑」会重开） */
export interface GtGameNow {
  running: boolean
  map?: string
  startedAtUtc?: string
  stale?: boolean
  staleReason?: string
}

export interface GtRunSummary {
  runId: string
  name: string
  /** 跑的场景文件（相对场景根，GameTest 1.2 起）：场景重名时按它认 */
  scenario?: string
  succeeded: boolean
  total: number
  failed: number
  startedAtUtc?: string
  durationMs?: number
  outputDir?: string
  /** blocked / aborted（GameTest 2.10.0）：不是测试失败，按 gt-run/outcome.tsx 画 */
  outcome?: string
  cancelled?: boolean
}

export interface GtScenarioFile {
  name?: string
  _note?: string
  stepDelayMs?: number
  /** 1 的场景里 click / type 没写 via 时是旧的代码级操作（「从这一步开始运行」要照样补上） */
  schemaVersion?: number
  steps: StepDef[]
}

/**
 * 一次运行每一步的结果：gt.report 直接回报告本身（不是 { report }）；超过 12000 字时 UE 把整份写进文件、
 * 只回 file，这时由面板读那份文件。disk：编辑器没连上，由面板从产物目录里的 report.json 读
 */
/** 预备段「确保游戏在跑」的结果：reused 沿用 / started 开了 / restarted 重开了（why 写原因）/ game 独立游戏进程 */
export interface GtPieInfo {
  pie?: 'reused' | 'started' | 'restarted' | 'game' | string
  why?: string
  ms?: number
  map?: string
}

/** 跑的过程中的环境事件（GameTest 2.10.0）：kind = pieStarted / pieEnded / focusLost / focusBack / focusPulled / aborted / artifacts / codeStale（2.15.0） */
export interface GtEnvEvent {
  kind: string
  /** 运行开始后多少毫秒 */
  atMs?: number
  /** 当时在跑的那一步 */
  step?: string
  note?: string
}

/** 一卷事件录像带的摘要（GameTest 2.15.0 报告的 events.<名字>）：整卷在 file（相对项目根的 .jsonl，一行一条） */
export interface GtEventTape {
  count?: number
  /** 超过 keep 被挤掉的最早几条 */
  dropped?: number
  contract?: string
  file?: string
}

/** 报告里除了每步记录，卡片和报告页还要的结论字段 */
export interface GtRunReport {
  steps: GtStep[]
  outcome?: GtJob['outcome']
  abortedReason?: string
  /** 人按了停止（GameTest 2.21.0） */
  cancelled?: boolean
  /** 报告没写进磁盘的原因（GameTest 2.21.0）：这次还能看，关了编辑器就没了 */
  reportError?: string
  pie?: GtPieInfo
  environment?: GtEnvEvent[]
  /** 第几次跑（GameTest 2.13.0 rerunOnFail 自动重跑时 > 1）和第一次的 runId：时好时坏时看第一次的报告 */
  attempt?: number
  firstRunId?: string
  /** onFail: retry 一共重做了几次（GameTest 2.21.0）：通过了但不为 0，说明有步骤偶尔失败 */
  retried?: number
  /** 失败停住后在现场改过写法的步骤 id（gt.debug retry）：这次能过只说明改法对 */
  patched?: string[]
  /** 这次的随机种子（GameTest 2.13.0，没固定时也记）；seedFixed 是运行配置或 gt.run 固定的 */
  seed?: number
  seedFixed?: boolean
  /** 运行配置的时间缩放（不是 1 时才有） */
  timeScale?: number
  /** 运行配置 uiLint 打开时：每个界面出现时检查的汇总 */
  uiLint?: Record<string, unknown>
  /** 开跑那一刻的脚本快照（GameTest 2.15.0）：从场景文件跑时才有 */
  snapshot?: GtSnapshot
  /** 事件录像带（GameTest 2.15.0）：录像带名 → 摘要 */
  events?: Record<string, GtEventTape>
}

/** 报告的 snapshot：dir 是快照目录（相对项目根），每个文件的路径相对场景根 */
export interface GtSnapshot {
  dir: string
  files: { path: string; sha1: string; bytes?: number }[]
  skipped?: string[]
}

type ReportJson = Partial<GtRunReport> & { truncated?: boolean; file?: string }

const pick = (r: ReportJson, steps: GtStep[]): GtRunReport => ({
  steps,
  ...(r.outcome && { outcome: r.outcome }),
  ...(r.abortedReason && { abortedReason: r.abortedReason }),
  ...(r.cancelled && { cancelled: true }),
  ...(r.reportError && { reportError: r.reportError }),
  ...(r.pie && { pie: r.pie }),
  ...(Array.isArray(r.environment) && r.environment.length && { environment: r.environment }),
  ...(r.attempt && r.attempt > 1 && { attempt: r.attempt, firstRunId: r.firstRunId }),
  ...(r.retried && { retried: r.retried }),
  ...(Array.isArray(r.patched) && r.patched.length && { patched: r.patched }),
  ...(typeof r.seed === 'number' && { seed: r.seed, seedFixed: r.seedFixed === true }),
  ...(typeof r.timeScale === 'number' && r.timeScale !== 1 && { timeScale: r.timeScale }),
  ...(r.uiLint && typeof r.uiLint === 'object' && { uiLint: r.uiLint }),
  ...(r.snapshot?.dir && Array.isArray(r.snapshot.files) && r.snapshot.files.length && { snapshot: r.snapshot }),
  ...(r.events && typeof r.events === 'object' && Object.keys(r.events).length && { events: r.events }),
})

export async function loadRunReport(project: string, runId: string, disk: boolean): Promise<GtRunReport> {
  const r = await op<ReportJson>(project, 'gt.report', { runId, ...(disk ? { disk: true } : {}) })
  if (r.steps) return pick(r, r.steps)
  // 报告太长写成了文件：顶层还留着结论字段，每步记录从文件读
  if (r.file) {
    const full = await ppost<ReportJson>(project, 'ext/gt/report', { file: r.file })
    return pick({ ...full, ...r }, full.steps ?? [])
  }
  return pick(r, [])
}

export async function loadReport(project: string, runId: string, disk: boolean): Promise<GtStep[]> {
  return (await loadRunReport(project, runId, disk)).steps
}

/**
 * 读作业（gt.job）：结果超过 UE 的 12000 字上限时 UE 只回摘要和 file，摘要里没有 phases / phase / steps / current，
 * 卡片就退回拿记录数比计划步数，显示「第 107/51 步」、预备段「停在第 1 步」（用户 2026-12-03，跑长脚本停在失败上时）。
 * 这时从文件读整份，摘要里现取的字段（game）照摘要的；batch 用文件里的，摘要里那份没有每个场景的明细（items）
 */
export async function loadJob(project: string, steps: number): Promise<GtJob> {
  const r = await op<GtJob & { truncated?: boolean; file?: string; hint?: string; chars?: number }>(project, 'gt.job', {
    steps,
  })
  if (!r.truncated || !r.file) return r
  const { truncated: _t, file, hint: _h, chars: _c, ...head } = r
  const full = await ppost<Partial<GtJob>>(project, 'ext/gt/report', { file }).catch(() => undefined)
  return full ? { ...full, ...head, batch: full.batch ?? head.batch, steps: full.steps ?? [] } : { ...head, steps: [] }
}
