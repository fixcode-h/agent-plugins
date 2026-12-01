import { Gauge } from 'lucide-react'
import { t } from '../../../host.ts'
import { durText } from '../gt-rows/tree-view.ts'
import { registerPayloadView, type PayloadViewProps } from './payload-views.ts'

/** 报告里一步的时间拆分（GameTest 2.15.0 的 timing）：为 0 的项 GameTest 不写 */
export interface GtStepTiming {
  /** 起步前因为步间隔（stepDelayMs）等的 */
  delayMs?: number
  /** 起步前因为 UI 操作间隔（uiStepGapMs）又等的 */
  uiGapMs?: number
  /** 等条件时成立后稳住花的（算在 durationMs 里） */
  settleMs?: number
  /** 剩下真正执行的 */
  runMs?: number
}

/** 起步前一共等了多久（步间隔 + UI 间隔）；没有 timing 或太短时 0 */
export const waitBeforeStart = (timing?: GtStepTiming) => (timing?.delayMs ?? 0) + (timing?.uiGapMs ?? 0)

/** 悬停说明：时间都花在哪（为 0 的不列） */
export function timingTitle(timing: GtStepTiming): string {
  const parts = [
    timing.delayMs ? t('步间隔 {d}', { d: durText(timing.delayMs) || `${Math.round(timing.delayMs)}ms` }) : '',
    timing.uiGapMs ? t('UI 操作间隔 {d}', { d: durText(timing.uiGapMs) || `${Math.round(timing.uiGapMs)}ms` }) : '',
    timing.settleMs ? t('稳住条件 {d}', { d: durText(timing.settleMs) || `${Math.round(timing.settleMs)}ms` }) : '',
    timing.runMs !== undefined
      ? t('真正执行 {d}', { d: durText(timing.runMs) || `${Math.round(timing.runMs)}ms` })
      : '',
  ].filter(Boolean)
  return t('时间花在：{parts}', { parts: parts.join(t('、')) })
}

/** 条的最大宽度：时间那一列很窄，只表示「等的占多少」，具体数字看旁边的字和悬停说明 */
const BAR_PX = 28

/**
 * 运行记录里一步前面的浅色条：起步前等了多久（设计稿 O5，用户 2026-12-01 定）。
 * 条的长度是「等的」占「等的 + 执行」的比例，后面写「等 1.0s」；10ms 以下不画（逻辑步骤紧挨着起步，不用看）
 */
export function StepWaitBar({ timing, durationMs }: { timing?: GtStepTiming; durationMs?: number }) {
  const wait = waitBeforeStart(timing)
  if (!timing || wait < 10) return null
  const share = wait / Math.max(1, wait + (durationMs ?? 0))
  return (
    <span
      data-gt-wait={Math.round(wait)}
      className="ue:mr-1.5 ue:inline-flex ue:items-center ue:gap-1 ue:align-middle ue:text-subtle"
      title={t('起步前等了 {d}。{more}', { d: durText(wait), more: timingTitle(timing) })}
    >
      <span
        className="ue:inline-block ue:h-1 ue:rounded-full ue:bg-subtle/35"
        style={{ width: Math.max(4, Math.round(BAR_PX * share)) }}
      />
      {t('等 {d}', { d: durText(wait) })}
    </span>
  )
}

/**
 * 块记录的 payload.timeScale（GameTest 2.15.0）：这一块是按什么时间缩放跑的。
 * 看结果时知道这段放慢 / 加快过，用时和平常不能直接比
 */
function BlockTimeScaleView({ payload }: PayloadViewProps) {
  const n = payload.timeScale
  if (typeof n !== 'number') return null
  return (
    <span data-gt-timescale={n} className="ue:inline-flex ue:items-center ue:gap-1 ue:text-caption ue:text-subtle">
      <Gauge className="ue:h-3 ue:w-3" />
      {n < 1 ? t('这一块放慢到 ×{n} 跑', { n }) : t('这一块加快到 ×{n} 跑', { n })}
    </span>
  )
}

registerPayloadView({ key: 'timeScale', View: BlockTimeScaleView })
