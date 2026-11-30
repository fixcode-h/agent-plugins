import { useState, type ReactNode } from 'react'
import { h, t } from '../host.ts'
import { StepIcon } from '../sections/uekit/gt-run/step-parts.tsx'
import type { GtJob } from '../sections/uekit/gt-run/types.ts'
import { groupPhases, pendingRows, type PhaseKey, type TreeRow } from '../sections/uekit/gt-rows/phases.ts'
import { PhaseRow, phaseSummary } from '../sections/uekit/gt-rows/PhaseHead.tsx'
import { stepTitle } from '../sections/uekit/gt-step-title.ts'
import { liveStepLine } from './state.ts'
import { Times } from '../sections/uekit/gt-debug/ReportRow.tsx'
import { TREE_TEXT, treePad, TreeRules } from '../sections/uekit/gt-rows/TreeLine.tsx'
import { durText } from '../sections/uekit/gt-rows/tree-view.ts'

/** 正在跑的那段最多列这么多行：整份结果跑完后看报告 */
const LIVE_ROWS = 12
/** 列不下时，已跑完的留最近几步，其余位置给下一步和后面的 */
const DONE_KEEP = 5

type Step = GtJob['steps'][number]
/** 脚本三段的顶层步骤（ext/gt/outline）：还没跑到的也列出来 */
export type GtOutline = Partial<Record<PhaseKey, Record<string, unknown>[]>>

/**
 * 跑着时卡片展开的内容：按预备 / 开始 / 结束分三段、按顺序跑（用户 2026-11-27、11-30），正在跑的那段展开，其余折成一行摘要（点开看），
 * 子脚本、块里的步骤缩进挂在调用 / 块那一步下面，块跑完（没失败）就收成一行；还没跑到的步骤也列出来，不打勾，跑完才打勾
 */
export function LivePhases({ job, outline }: { job?: GtJob; outline?: GtOutline }) {
  // 附带 GM 外面包的那层（<路径>#hooks）不列：主步骤和每条附带 GM 各有一条记录（和报告一致）
  const steps = (job?.steps ?? []).filter((s) => !String(s.path ?? '').endsWith('#hooks'))
  const groups = groupPhases(steps, { live: true, phase: job?.phase, phases: job?.phases })
  // 人点过的按人点的，没点过的跟着跑到哪段走
  const [manual, setManual] = useState<Partial<Record<PhaseKey, boolean>>>({})
  return (
    <div className="ue:flex ue:flex-col ue:divide-y ue:divide-line/60 ue:py-0.5">
      {groups.map((g) => {
        const def = outline?.[g.phase]
        const waiting = g.state === 'running' || g.state === 'pending'
        const later = waiting ? pendingRows(g.phase, steps, g.rows, def, g.state === 'running') : []
        // 跑完的块只留块那一行，块里的步骤看报告：列出来的行和「第 n/m 步」对得上
        const visible = g.rows.filter((r) => !r.inDone)
        const all = [...visible, ...later]
        const open = manual[g.phase] ?? g.state === 'running'
        const canOpen = all.length > 0
        // 列不下时：已跑完的留最近几步，接着是下一步和后面的
        const start = Math.max(0, Math.min(visible.length - DONE_KEEP, all.length - LIVE_ROWS))
        const shown = all.slice(start, start + LIVE_ROWS)
        // 「前面 / 后面几步」只数顶层（和「第 n/m 步」一个口径），块里的行不算
        const tops = (rows: TreeRow<Step>[]) => rows.filter((r) => r.depth === 0).length
        const before = tops(all.slice(0, start))
        const after = tops(all.slice(start + shown.length))
        // 正在跑的那一行（整行高亮）：下一个要跑的步骤；块、子脚本跑到一半时是最里层还在跑的那个块
        const nextAt = shown.findIndex((r) => r.next)
        const runningAt =
          g.state !== 'running' ? -1 : nextAt >= 0 ? nextAt : shown.findLastIndex((r) => !r.step && !r.pending)
        return (
          <div key={g.phase} className="ue:py-0.5">
            <div className="ue:px-3">
              <PhaseRow
                phase={g.phase}
                state={g.state}
                summary={phaseSummary(g.state, g.done, g.total)}
                open={open && canOpen}
                onToggle={canOpen ? () => setManual((m) => ({ ...m, [g.phase]: !open })) : undefined}
              />
            </div>
            {open && canOpen && (
              <ul className="ue:flex ue:flex-col ue:pb-1">
                {start > 0 && <More text={before ? t('前面 {n} 步已跑完', { n: before }) : '…'} />}
                {shown.map((row, i) => (
                  <LiveRow
                    key={start + i}
                    row={row}
                    phase={g.phase}
                    outline={def}
                    rule={i > 0 || start > 0}
                    running={i === runningAt}
                  />
                ))}
                {after > 0 && <More text={t('后面还有 {n} 步', { n: after })} />}
              </ul>
            )}
          </div>
        )
      })}
      {!steps.length && !outline && <p className="ue:py-1 ue:text-subtle">{t('等第一步的结果…')}</p>}
    </div>
  )
}

function More({ text }: { text: string }) {
  return (
    <li className="ue:py-1 ue:text-caption ue:text-subtle" style={{ paddingLeft: treePad(0) + TREE_TEXT }}>
      {text}
    </li>
  )
}

/** 调用 / 块占位行显示的名称：脚本里写的名称 / 按动作拼的一句；顶层的块按序号对到脚本，块里的块只有路径 */
const nameOf = (row: TreeRow<Step>, phase: PhaseKey, outline?: Record<string, unknown>[]) => {
  const at = new RegExp(`^${phase}\\.(\\d+)$`).exec(row.key)
  const def = outline?.find((d) => d.id === row.key) ?? (at ? outline?.[Number(at[1])] : undefined)
  if (def) return stepTitle(def)
  return row.kind === 'block' ? t('步骤 {name}', { name: row.key }) : t('调用 {name}', { name: row.key })
}

/** 正在跑的那一行：淡青底 + 左边一条线（和报告里失败行的画法一样，颜色换成「运行中」） */
const RUN_STYLE = {
  background: 'color-mix(in oklab, var(--run) 8%, transparent)',
  boxShadow: 'inset 2px 0 0 var(--run)',
}

/** 一行的外框：缩进、上级块的竖线、和上一行之间的分隔线（和报告同一套，TreeLine） */
function Line({
  depth,
  rule,
  running,
  children,
  ...rest
}: {
  depth: number
  rule: boolean
  running?: boolean
  children: ReactNode
  title?: string
  'data-gt-pending'?: string
}) {
  return (
    <li className="ue:relative" style={running ? RUN_STYLE : undefined} {...rest}>
      <TreeRules depth={depth} rule={rule} />
      <div
        className="ue:flex ue:min-h-7 ue:min-w-0 ue:items-center ue:gap-2 ue:py-1 ue:pr-3"
        style={{ paddingLeft: treePad(depth) + 14 + 8 }}
      >
        {children}
      </div>
    </li>
  )
}

function LiveRow({
  row,
  phase,
  outline,
  rule,
  running,
}: {
  row: TreeRow<Step>
  phase: PhaseKey
  outline?: Record<string, unknown>[]
  rule: boolean
  /** 正在跑的那一行：整行高亮 */
  running?: boolean
}) {
  const { cn } = h()
  if (row.pending)
    // 还没跑到：空心圈、淡色；下一个要跑的转圈、整行高亮
    return (
      <Line depth={row.depth} rule={rule} running={running} data-gt-pending={row.next ? 'next' : 'later'}>
        <StepIcon live={row.next} />
        <span className={cn('ue:min-w-0 ue:truncate', row.next ? 'ue:text-fg' : 'ue:text-subtle')}>
          {stepTitle(row.pending)}
        </span>
      </Line>
    )
  if (!row.step)
    // 子脚本、块还在跑：调用 / 块那一步的记录要等它跑完才有，先列一行占位，里面的步骤挂在下面
    return (
      <Line depth={row.depth} rule={rule} running={running}>
        <StepIcon live />
        <span className="ue:truncate ue:text-fg">{nameOf(row, phase, outline)}</span>
      </Line>
    )
  const s = row.step
  const line = liveStepLine(s)
  const bad = s.status === 'failed' && !s.warn
  return (
    <Line depth={row.depth} rule={rule} title={line.detail || undefined}>
      <StepIcon s={s.warn ? 'warned' : s.status} />
      <span
        className={cn(
          line.code ? 'ue:shrink-0 ue:font-mono ue:text-muted' : 'ue:min-w-0 ue:truncate ue:font-medium',
          !line.code && (bad ? 'ue:text-danger' : 'ue:text-fg'),
        )}
      >
        {line.title}
      </span>
      <Times n={row.times} />
      <span className={cn('ue:min-w-0 ue:flex-1 ue:truncate', bad ? 'ue:text-danger' : 'ue:text-subtle')}>
        {line.detail}
      </span>
      <span
        className={cn(
          'ue:shrink-0 ue:font-mono ue:text-caption',
          (s.durationMs ?? 0) >= 1000 ? 'ue:text-fg' : 'ue:text-subtle',
        )}
      >
        {durText(s.durationMs)}
      </span>
    </Line>
  )
}
