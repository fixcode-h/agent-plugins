import type { ComponentType, ReactNode } from 'react'
import type { GtOverviewLine, GtRunOutcome } from '../../../../shared/gt-stats/overview.ts'
import { h, t } from '../../../host.ts'
import { OUTCOME_BG, OUTCOME_LABEL, type RunOutcome } from '../gt-run/outcome.tsx'
import { ms } from '../gt-run/step-parts.tsx'

/**
 * 回归总览（GameTest 全面审视 M1，效果图 3）的小部件：数字块、卡片外框、矩阵一行。
 * 颜色只用结论的共用色（gt-run/outcome.tsx），flaky 是包 C 加的第五种结论，outcome.tsx 还没有时按琥珀色画
 */
const bgOf = (o: GtRunOutcome) => (OUTCOME_BG as Record<string, string>)[o] ?? 'ue:bg-warning'
const labelOf = (o: GtRunOutcome) => (OUTCOME_LABEL as Record<string, () => string>)[o]?.() ?? t('时好时坏')

export function Tile({
  icon: Icon,
  tone,
  label,
  value,
  sub,
}: {
  icon: ComponentType<{ className?: string }>
  tone?: string
  label: string
  value: ReactNode
  sub?: ReactNode
}) {
  const { cn } = h()
  return (
    <div className="ue:flex ue:min-w-0 ue:flex-col ue:gap-1 ue:rounded-xl ue:border ue:border-line ue:bg-card ue:px-4 ue:py-3">
      <span className="ue:flex ue:items-center ue:gap-1.5 ue:text-footnote ue:text-muted">
        <Icon className={cn('ue:h-3.5 ue:w-3.5 ue:shrink-0', tone)} />
        <span className="ue:truncate">{label}</span>
      </span>
      <span className={cn('ue:text-title ue:font-semibold ue:tabular-nums', tone ?? 'ue:text-fg')}>{value}</span>
      {sub && <span className="ue:truncate ue:text-caption ue:text-subtle">{sub}</span>}
    </div>
  )
}

export function Card({
  icon: Icon,
  title,
  right,
  children,
  className,
}: {
  icon: ComponentType<{ className?: string }>
  title: string
  right?: ReactNode
  children: ReactNode
  className?: string
}) {
  const { cn } = h()
  return (
    <section
      className={cn(
        'ue:flex ue:min-w-0 ue:flex-col ue:overflow-hidden ue:rounded-xl ue:border ue:border-line ue:bg-card',
        className,
      )}
    >
      <header className="ue:flex ue:min-h-10 ue:items-center ue:gap-2 ue:border-b ue:border-line ue:px-4 ue:py-2">
        <Icon className="ue:h-4 ue:w-4 ue:shrink-0 ue:text-subtle" />
        <span className="ue:text-body ue:font-medium ue:text-fg">{title}</span>
        <span className="ue:ml-auto ue:flex ue:min-w-0 ue:items-center ue:gap-2 ue:text-footnote ue:text-subtle">
          {right}
        </span>
      </header>
      {children}
    </section>
  )
}

/** 线的状态小标：新坏、一直红、时好时坏 */
export function StateBadge({ line }: { line: GtOverviewLine }) {
  const { cn } = h()
  const m =
    line.state === 'newBroken'
      ? { text: t('新坏'), tone: 'ue:bg-danger/12 ue:text-danger' }
      : line.state === 'alwaysRed'
        ? { text: t('一直红'), tone: 'ue:bg-hover ue:text-muted' }
        : line.state === 'flaky'
          ? { text: t('时好时坏'), tone: 'ue:bg-warning/15 ue:text-warning' }
          : undefined
  if (!m) return null
  return (
    <span
      className={cn('ue:shrink-0 ue:rounded-(--c-badge-radius) ue:px-1.5 ue:text-caption', m.tone)}
      title={
        line.state === 'flaky' && line.flakyOf
          ? t('同一版脚本最近 {n} 次里失败 {f} 次', { n: line.flakyOf, f: line.flakyFails ?? 0 })
          : undefined
      }
    >
      {m.text}
    </span>
  )
}

/** 矩阵的一行：名字（按表跑的带行名）、最近 cols 格（最旧在左、最新在右）、通过率、最近一次耗时 */
export function MatrixRow({
  line,
  cols,
  onOpen,
}: {
  line: GtOverviewLine
  cols: number
  onOpen: (scenario: string, runId?: string) => void
}) {
  const { cn } = h()
  const cells = [...line.cells].reverse()
  const pad = cols - cells.length
  return (
    <div className="ue:grid ue:h-8 ue:grid-cols-[minmax(0,1fr)_auto_48px_56px] ue:items-center ue:gap-3 ue:border-t ue:border-line/55 ue:px-4 ue:text-footnote ue:hover:bg-sel/40">
      <button
        type="button"
        className="ue:flex ue:min-w-0 ue:cursor-pointer ue:items-center ue:gap-2 ue:text-left"
        onClick={() => onOpen(line.scenario)}
        title={line.scenario}
      >
        <span className="ue:truncate ue:text-fg">{line.name}</span>
        {line.row && <span className="ue:shrink-0 ue:font-mono ue:text-muted">{line.row}</span>}
        <StateBadge line={line} />
      </button>
      <span className="ue:flex ue:items-center ue:gap-[3px]">
        {Array.from({ length: pad }, (_, i) => (
          <span key={`p${i}`} className="ue:h-4 ue:w-4 ue:rounded-[3px] ue:bg-sel/60" />
        ))}
        {cells.map((c, i) => (
          <button
            key={c.runId ?? i}
            type="button"
            onClick={() => onOpen(line.scenario, c.runId)}
            title={[
              labelOf(c.outcome),
              c.at ? new Date(c.at).toLocaleString() : '',
              c.ms !== undefined ? ms(c.ms) : '',
              c.step ? t('第 {n} 步', { n: c.step }) : '',
              c.message ?? '',
            ]
              .filter(Boolean)
              .join(' · ')}
            className={cn('ue:h-4 ue:w-4 ue:cursor-pointer ue:rounded-[3px] ue:hover:opacity-80', bgOf(c.outcome))}
          />
        ))}
      </span>
      <span
        className={cn(
          'ue:text-right ue:tabular-nums',
          line.passRate === undefined ? 'ue:text-subtle' : line.passRate < 1 ? 'ue:text-danger' : 'ue:text-muted',
        )}
      >
        {line.passRate === undefined ? '—' : `${Math.round(line.passRate * 100)}%`}
      </span>
      <span className="ue:text-right ue:text-subtle ue:tabular-nums">{ms(line.lastMs)}</span>
    </div>
  )
}

/** 矩阵上方的图例：只列共用的四种结论 */
export function Legend() {
  const outcomes: RunOutcome[] = ['passed', 'failed', 'blocked', 'aborted']
  return (
    <span className="ue:flex ue:flex-wrap ue:items-center ue:gap-3">
      {outcomes.map((o) => (
        <span key={o} className="ue:flex ue:items-center ue:gap-1">
          <span className={`ue:h-2.5 ue:w-2.5 ue:rounded-[2px] ${OUTCOME_BG[o]}`} />
          {OUTCOME_LABEL[o]()}
        </span>
      ))}
    </span>
  )
}

/** 一条进度条（覆盖、常错的条） */
export function Bar({ value, tone = 'ue:bg-accent' }: { value: number; tone?: string }) {
  const { cn } = h()
  return (
    <span className="ue:h-1.5 ue:min-w-12 ue:flex-1 ue:overflow-hidden ue:rounded-full ue:bg-sel">
      <span
        className={cn('ue:block ue:h-full ue:rounded-full', tone)}
        style={{ width: `${Math.max(0, Math.min(1, value)) * 100}%` }}
      />
    </span>
  )
}
