import { CirclePause } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { h, t } from '../host.ts'
import { StepIcon } from '../sections/uekit/gt-run/step-parts.tsx'
import type { GtCurrentStep, GtJob } from '../sections/uekit/gt-run/types.ts'
import { groupPhases, pendingRows, type PhaseKey, type TreeRow } from '../sections/uekit/gt-rows/phases.ts'
import { PhaseRow, phaseSummary } from '../sections/uekit/gt-rows/PhaseHead.tsx'
import { stepTitle } from '../sections/uekit/gt-step-title.ts'
import { liveStepLine } from './state.ts'
import { blockFailed, hasRecord } from './live-rows.ts'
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
  const done = (job?.steps ?? []).filter((s) => !String(s.path ?? '').endsWith('#hooks'))
  // 停住了（断点、to / through、失败后现场停住 pauseOnFail）：不再转圈，停住的那一步标暂停，失败的照常标红叉（用户 2026-12-01）
  const paused = job?.status === 'paused'
  // 正在跑的那一步（GameTest 2.16.0 的 current）：没有记录前先补一条「正在跑」的，挂在它所在的块 / 调用下面。
  // 停住时 current 还指着停住的那一步：它已经有记录（失败停住、through 停在跑完后）就不补，补了会把失败那条合并盖掉
  const live = job?.busy && !(paused && hasRecord(done, job.current)) ? liveRecord(job.current, paused) : undefined
  const steps = live ? [...done, live] : done
  const groups = groupPhases(steps, { live: true, phase: job?.phase, phases: job?.phases, paused })
  // 人点过的按人点的，没点过的跟着跑到哪段走
  const [manual, setManual] = useState<Partial<Record<PhaseKey, boolean>>>({})
  return (
    <div className="ue:flex ue:flex-col ue:divide-y ue:divide-line/60 ue:py-0.5">
      {groups.map((g) => {
        const def = outline?.[g.phase]
        const waiting = g.state === 'running' || g.state === 'pending'
        const later =
          waiting || g.state === 'paused' ? pendingRows(g.phase, steps, g.rows, def, g.state === 'running') : []
        // 跑完的块只留块那一行，块里的步骤看报告：列出来的行和「第 n/m 步」对得上
        const visible = g.rows.filter((r) => !r.inDone)
        const all = [...visible, ...later]
        const open = manual[g.phase] ?? (g.state === 'running' || g.state === 'paused')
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
        const liveAt = shown.findIndex((r) => r.step?.status === LIVE || r.step?.status === PAUSED)
        const runningAt =
          g.state === 'paused'
            ? liveAt
            : g.state !== 'running'
              ? -1
              : liveAt >= 0
                ? liveAt
                : nextAt >= 0
                  ? nextAt
                  : shown.findLastIndex((r) => !r.step && !r.pending)
        return (
          <div key={g.phase} className="ue:py-0.5">
            <div className="ue:px-3">
              <PhaseRow
                phase={g.phase}
                state={g.state}
                failed={g.failed}
                summary={phaseSummary(g.state, g.done, g.total, g.failed)}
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
                    current={job?.current}
                    failed={blockFailed(shown, i)}
                    paused={paused}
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

/** 正在跑、还没有记录的那一步的状态（只在卡片里用，不进报告） */
const LIVE = 'running'
/** 停在这一步、还没跑（断点、to）：暂停图标 */
const PAUSED = 'paused'

/** gt.job 的 current 变成一条记录：叶子才补（块自己的记录是「块跑完」的意思，补了会把块提前收口） */
function liveRecord(c: GtCurrentStep | undefined, paused: boolean): Step | undefined {
  if (!c || c.block || !c.step) return undefined
  const s = c.step
  const str = (k: string) => (typeof s[k] === 'string' ? (s[k] as string) : undefined)
  return {
    index: -1,
    id: c.id,
    path: c.path,
    calls: c.calls,
    setup: c.setup,
    teardown: c.teardown,
    action: str('action') ?? '',
    title: str('title'),
    note: str('note'),
    target: str('target'),
    status: paused ? PAUSED : LIVE,
    message: paused ? t('停在这里') : t('正在跑'),
  } as Step
}

/** 调用 / 块占位行显示的名称：脚本里写的名称 / 按动作拼的一句；顶层的块按序号对到脚本，块里的块只有路径 */
const nameOf = (row: TreeRow<Step>, phase: PhaseKey, outline?: Record<string, unknown>[], current?: GtCurrentStep) => {
  // 外面开着的块和调用（GameTest 2.16.0 current.stack）：子脚本里的块在打开的脚本里对不上，按它显示名字
  const open = current?.stack?.find((x) => x.key === row.key || x.path === row.key)
  if (open?.step) return stepTitle(open.step)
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
  'data-gt-block'?: string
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

function PausedIcon() {
  return <CirclePause className="ue:h-3.5 ue:w-3.5 ue:shrink-0 ue:text-warning" />
}

function LiveRow({
  row,
  phase,
  outline,
  rule,
  running,
  current,
  failed,
  paused,
}: {
  row: TreeRow<Step>
  phase: PhaseKey
  outline?: Record<string, unknown>[]
  rule: boolean
  /** 正在跑的那一行：整行高亮 */
  running?: boolean
  current?: GtCurrentStep
  /** 占位行（块、调用）里有失败的步骤 */
  failed?: boolean
  /** 整次运行停住了：占位行、下一步都不再转圈 */
  paused?: boolean
}) {
  const { cn } = h()
  if (row.pending)
    // 还没跑到：空心圈、淡色；下一个要跑的转圈、整行高亮
    return (
      <Line depth={row.depth} rule={rule} running={running} data-gt-pending={row.next ? 'next' : 'later'}>
        <StepIcon live={row.next && !paused} />
        <span className={cn('ue:min-w-0 ue:truncate', row.next ? 'ue:text-fg' : 'ue:text-subtle')}>
          {stepTitle(row.pending)}
        </span>
      </Line>
    )
  if (!row.step)
    // 子脚本、块还在跑：调用 / 块那一步的记录要等它跑完才有，先列一行占位，里面的步骤挂在下面
    return (
      <Line
        depth={row.depth}
        rule={rule}
        running={running}
        data-gt-block={failed ? 'failed' : paused ? 'paused' : 'running'}
      >
        {failed ? <StepIcon s="failed" /> : paused ? <PausedIcon /> : <StepIcon live />}
        <span className={cn('ue:truncate', failed ? 'ue:text-danger' : 'ue:text-fg')}>
          {nameOf(row, phase, outline, current)}
        </span>
        {row.round && (
          <span className="ue:shrink-0 ue:text-caption ue:text-run">{t('第 {n} 轮', { n: row.round })}</span>
        )}
      </Line>
    )
  const s = row.step
  const line = liveStepLine(s)
  if (row.stale && s.status !== LIVE && s.status !== PAUSED)
    // 循环进了下一轮、这一轮还没跑到：按等待画（空心圈、淡色），留着跑过几次；上一轮的结果不再显示，免得像这一轮已经跑完
    return (
      <Line depth={row.depth} rule={rule} data-gt-pending="later">
        <StepIcon />
        <span className={cn('ue:min-w-0 ue:truncate ue:text-subtle', line.code && 'ue:font-mono')}>{line.title}</span>
        <Times n={row.times} />
      </Line>
    )
  if (s.status === PAUSED)
    // 停在这一步、还没跑（断点、to）
    return (
      <Line depth={row.depth} rule={rule} running={running} data-gt-pending="paused">
        <PausedIcon />
        <span className="ue:min-w-0 ue:truncate ue:font-medium ue:text-fg">
          {stepTitle(current?.step, s.action, s.target)}
        </span>
        <span className="ue:shrink-0 ue:text-caption ue:text-warning">{t('停在这里')}</span>
      </Line>
    )
  if (s.status === LIVE)
    // 正在跑的这一步：转圈、整行高亮，名字按这一步的字段生成（子脚本里的也有名字）
    return (
      <Line depth={row.depth} rule={rule} running={running} data-gt-pending="current">
        <StepIcon live />
        <span className="ue:min-w-0 ue:truncate ue:font-medium ue:text-fg">
          {stepTitle(current?.step, s.action, s.target)}
        </span>
        <span className="ue:shrink-0 ue:text-caption ue:text-run">{t('正在跑')}</span>
      </Line>
    )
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
