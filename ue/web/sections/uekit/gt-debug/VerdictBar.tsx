import { RotateCcw, Sparkles } from 'lucide-react'
import type { ReactNode } from 'react'
import { h, t } from '../../../host.ts'
import { OutcomeIcon, OUTCOME_TEXT, type RunOutcome } from '../gt-run/outcome.tsx'

/** 结论条要说的：结论、一句话、补充说明 */
export interface Verdict {
  outcome: RunOutcome
  /** 一句话（「第 2 步「点使用」失败」「游戏中途被停止」） */
  title: string
  /** 补充：失败原因、该怎么办 */
  detail?: string
  /** 右边的小字（共 N 步、N 条警告） */
  meta?: string
}

const BOX: Record<RunOutcome, string> = {
  passed: 'ue:border-success/30 ue:bg-success/6',
  failed: 'ue:border-danger/35 ue:bg-danger/6',
  flaky: 'ue:border-danger/35 ue:bg-danger/6',
  blocked: 'ue:border-warning/35 ue:bg-warning/8',
  aborted: 'ue:border-warning/35 ue:bg-warning/8',
  cancelled: 'ue:border-line ue:bg-sel/40',
}

/**
 * 报告顶上的结论条（全面审视 U6）：以前标题行写一遍「游戏中途被停止」、下面卡片又写一遍「PIE 被停止」，
 * 现在一条说清：图标 + 一句话 + 补充说明 + 能直接做的事（重跑、让 Agent 看；别的包往 actions 里加，例如套用候选）
 */
export function VerdictBar({
  v,
  onRerun,
  onAgent,
  actions,
}: {
  v: Verdict
  onRerun?: () => void
  onAgent?: () => void
  actions?: ReactNode
}) {
  const { cn, ui } = h()
  const hasActions = !!(onRerun || onAgent || actions)
  return (
    <div
      data-gt-verdict={v.outcome}
      className={cn('ue:mx-3 ue:mt-3 ue:rounded-lg ue:border ue:px-3 ue:py-2.5', BOX[v.outcome])}
    >
      <div className="ue:flex ue:min-w-0 ue:items-center ue:gap-2">
        <OutcomeIcon outcome={v.outcome} className="ue:h-4 ue:w-4 ue:shrink-0" />
        <span className={cn('ue:min-w-0 ue:flex-1 ue:truncate ue:text-body ue:font-semibold', OUTCOME_TEXT[v.outcome])}>
          {v.title}
        </span>
        {v.meta && <span className="ue:shrink-0 ue:text-caption ue:text-subtle">{v.meta}</span>}
      </div>
      {v.detail && <p className="ue:mt-1 ue:ml-6 ue:text-footnote ue:break-words ue:text-muted">{v.detail}</p>}
      {hasActions && (
        <div className="ue:mt-2 ue:ml-6 ue:flex ue:flex-wrap ue:gap-1.5">
          {actions}
          {onAgent && (
            <ui.Button size="sm" variant="secondary" onClick={onAgent}>
              <Sparkles className="ue:h-3.5 ue:w-3.5" />
              {t('让 Agent 看')}
            </ui.Button>
          )}
          {onRerun && (
            <ui.Button size="sm" variant="secondary" onClick={onRerun}>
              <RotateCcw className="ue:h-3.5 ue:w-3.5" />
              {t('重跑')}
            </ui.Button>
          )}
        </div>
      )}
    </div>
  )
}
