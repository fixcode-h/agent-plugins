import { CircleAlert, CircleCheck, CircleDashed, CircleSlash, CircleStop, CircleX } from 'lucide-react'
import { h, t } from '../../../host.ts'

/**
 * 一次运行的结论四种（GameTest 2.8.0 / 2.10.0，碰杯复盘 O1）：通过、失败、前置不满足、游戏被停止。
 * 后两种不是测试失败：列表、历史条、对话卡片、批量汇总都按这一份画，颜色和说法一致（以前历史里一律红叉）。
 * GameTest 2.13.0 加「时好时坏」（flaky）：失败后原样重跑才通过，算不通过，要先修不稳定。
 * GameTest 2.21.0 起人按了停止也报 aborted、另带 cancelled：分出来叫「已停止」，和游戏自己没了不是一回事
 */
export type RunOutcome = 'passed' | 'failed' | 'flaky' | 'blocked' | 'aborted' | 'cancelled'

/** 运行摘要（gt.runs、gt.history 的一条）→ 结论；旧 GameTest 没有 outcome，按 succeeded */
export function outcomeOfRun(r: { succeeded?: boolean; outcome?: string; cancelled?: boolean }): RunOutcome {
  if (r.outcome === 'aborted' && r.cancelled) return 'cancelled'
  if (r.outcome === 'blocked' || r.outcome === 'aborted' || r.outcome === 'flaky') return r.outcome
  return r.succeeded ? 'passed' : 'failed'
}

const MARKS: Record<string, RunOutcome> = { p: 'passed', f: 'failed', k: 'flaky', b: 'blocked', a: 'aborted' }

/** 历史串的一格（p / f / b / a，GameTest 2.10.0 起后两种，2.13.0 起 k 时好时坏；a 里分不出是不是人停的）→ 结论；认不出的空格返回 undefined */
export function outcomeOfMark(m: string): RunOutcome | undefined {
  return MARKS[m]
}

export const OUTCOME_LABEL: Record<RunOutcome, () => string> = {
  passed: () => t('通过'),
  failed: () => t('失败'),
  flaky: () => t('时好时坏'),
  blocked: () => t('前置不满足'),
  aborted: () => t('游戏被停止'),
  cancelled: () => t('已停止'),
}

/** 文字色、历史条的底色 */
export const OUTCOME_TEXT: Record<RunOutcome, string> = {
  passed: 'ue:text-success',
  failed: 'ue:text-danger',
  flaky: 'ue:text-danger',
  blocked: 'ue:text-warning',
  aborted: 'ue:text-warning',
  cancelled: 'ue:text-muted',
}
export const OUTCOME_BG: Record<RunOutcome, string> = {
  passed: 'ue:bg-success',
  failed: 'ue:bg-danger',
  flaky: 'ue:bg-danger/55',
  blocked: 'ue:bg-warning',
  aborted: 'ue:bg-warning/50',
  cancelled: 'ue:bg-subtle/50',
}

const ICON = {
  passed: CircleCheck,
  failed: CircleX,
  flaky: CircleDashed,
  blocked: CircleAlert,
  aborted: CircleSlash,
  cancelled: CircleStop,
}

export function OutcomeIcon({ outcome, className }: { outcome: RunOutcome; className?: string }) {
  const { cn } = h()
  const Icon = ICON[outcome]
  return (
    <Icon
      data-gt-outcome={outcome}
      aria-label={OUTCOME_LABEL[outcome]()}
      className={cn('ue:shrink-0', OUTCOME_TEXT[outcome], className)}
    />
  )
}
