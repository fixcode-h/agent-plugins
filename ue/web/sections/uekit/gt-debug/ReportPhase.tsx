import type { GtPath, GtScript } from '../../../../shared/gt-script/index.ts'
import { h, t } from '../../../host.ts'
import type { GtStep as ReportStep } from '../gt-run/step-parts.tsx'
import type { PhaseGroup } from '../gt-rows/phases.ts'
import { PhaseRow, phaseSummary } from '../gt-rows/PhaseHead.tsx'
import { childCounts, defaultCollapsed, durText, failedLeaves, topDuration, visibleRows } from '../gt-rows/tree-view.ts'
import { ReportRow } from './ReportRow.tsx'

/** 报告里一段要的上下文（RunReport 传下来，免得一长串参数） */
export interface ReportPhaseCtx {
  doc?: GtScript
  project: string
  onSelect: (p: GtPath) => void
  /** 游戏被停：失败的那步按「被打断」画 */
  aborted: boolean
  bad: (s: ReportStep) => boolean
  onlyBad: boolean
  /** 人点过的块折叠状态：`<段>:<行号>` → 收起 */
  folds: Record<string, boolean>
  setFold: (id: string, collapsed: boolean) => void
  flash?: string
}

/**
 * 报告的一段（用户 2026-11-30）：段标题能折叠、右边是这段的总用时；
 * 下面的步骤按树缩进，通过的块默认收起，「只看失败」时只留失败的步骤和它们的上级块
 */
export function ReportPhase({
  g,
  open,
  onToggle,
  ctx,
}: {
  g: PhaseGroup<ReportStep>
  open: boolean
  onToggle: () => void
  ctx: ReportPhaseCtx
}) {
  const { cn } = h()
  const rows = g.rows
  const kids = childCounts(rows)
  const defaults = defaultCollapsed(rows, ctx.bad)
  const isFolded = (i: number) => ctx.folds[`${g.phase}:${i}`] ?? defaults.has(i)
  const collapsed = new Set(rows.map((_, i) => i).filter(isFolded))
  const shown = visibleRows(rows, collapsed, ctx.onlyBad ? ctx.bad : undefined)
  const leaves = new Set(failedLeaves(rows, ctx.bad))
  const fails = leaves.size
  const can = rows.length > 0
  // 游戏被停：被打断的那段不算失败，琥珀色写「被打断」
  const interrupted = ctx.aborted && g.state === 'failed'
  const summary = interrupted
    ? t('被打断（游戏停了）')
    : g.state === 'failed' && fails
      ? t('{n} 步 · 失败 {m} 步', { n: g.total ?? g.done, m: fails })
      : phaseSummary(g.state, g.done, g.total)
  const ms = topDuration(rows)
  if (ctx.onlyBad && !shown.length) return null
  return (
    <section data-gt-report-phase={g.phase} className="ue:border-t ue:border-line/60">
      <div className={cn('ue:px-3', can && 'ue:hover:bg-hover')}>
        <PhaseRow
          phase={g.phase}
          state={interrupted ? 'blocked' : g.state}
          summary={summary}
          open={open && can}
          onToggle={can ? onToggle : undefined}
          right={
            <span
              className={cn(
                'ue:shrink-0 ue:font-mono ue:text-caption',
                (ms ?? 0) >= 1000 ? 'ue:text-fg' : 'ue:text-subtle',
              )}
            >
              {durText(ms)}
            </span>
          }
        />
      </div>
      {open && can && (
        <ol className="ue:flex ue:flex-col ue:pb-1">
          {shown.map((i, n) => {
            const id = `${g.phase}:${i}`
            return (
              <ReportRow
                key={i}
                id={id}
                row={rows[i]}
                doc={ctx.doc}
                project={ctx.project}
                onSelect={ctx.onSelect}
                aborted={ctx.aborted}
                rule={n > 0}
                kids={ctx.onlyBad ? 0 : kids[i]}
                collapsed={collapsed.has(i)}
                onToggle={() => ctx.setFold(id, !collapsed.has(i))}
                flash={ctx.flash === id}
                failedHere={leaves.has(i)}
              />
            )
          })}
        </ol>
      )}
    </section>
  )
}
