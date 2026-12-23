import { Loader2 } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { GtPath, GtScript } from '../../../../shared/gt-script/index.ts'
import { h, t } from '../../../host.ts'
import { ErrorText } from '../../../ui.tsx'
import {
  loadRunReport,
  type GtEnvEvent,
  type GtEventTape,
  type GtPieInfo,
  type GtRunReport,
  type GtSnapshot,
} from '../gt-run/types.ts'
import { RunChecksLine, type RunChecks } from '../gt-checks/RunChecksLine.tsx'
import { EnvTimeline } from './EnvTimeline.tsx'
import { EventTapes } from './EventTapes.tsx'
import { SnapshotLine } from './SnapshotLine.tsx'
import { ms, type GtStep as ReportStep } from '../gt-run/step-parts.tsx'
import { groupPhases, listedSteps, outcomeOf, PHASE_TITLE, type PhaseGroup, type PhaseKey } from '../gt-rows/phases.ts'
import { ancestorsOf, failedLeaves } from '../gt-rows/tree-view.ts'
import { FailList, type FailItem } from './FailList.tsx'
import { ReportPhase } from './ReportPhase.tsx'
import { recordName } from './lookup.ts'
import { reportRowName } from './ReportRow.tsx'
import { ReportVerdict, verdictOf } from './ReportVerdict.tsx'
import { fixOf } from '../../../../shared/gt-run/fix.ts'
import type { GtHistoryRun } from '../gt-step-history.ts'
import { FailTriage, FixAction } from './FailTriage.tsx'
import type { ApplyFix } from './FixCandidates.tsx'

/**
 * 「报告」页 / 对话卡片展开后：这次运行跑完后读 gt.report（协议第 11 节：每步带 id、path，块结束记一条 block），
 * 按预备 / 开始 / 结束分段、按层缩进列出，失败的写原因、每步下面列调函数的返回值和这一步用到的变量当时的值（payload.vars）。
 * 用户 2026-11-30：失败的步骤放最上面能直接定位，通过的段和块默认收起（卡片里），步骤之间用线分开，可以「只看失败」。
 * 点一行选中那一步。跑着时不读（报告还没写完）
 */
export function RunReport({
  project,
  runId,
  active,
  doc,
  onSelect,
  disk,
  inCard,
  onRerun,
  history,
  onFix,
}: {
  project: string
  runId?: string
  active: boolean
  /** 编辑器没连上：由面板从磁盘读报告 */
  disk?: boolean
  doc?: GtScript
  onSelect: (p: GtPath) => void
  /** 在对话卡片里：标题行已经写了结论，不再写一遍；通过的段默认收起 */
  inCard?: boolean
  /** 结论条上的「重跑」（编辑页给） */
  onRerun?: () => void
  /** 这个脚本最近几次运行：和上次通过对比用 */
  history?: GtHistoryRun[]
  /** 套用失败候选（编辑页给：改脚本，给了 from 就存盘后从这步跑） */
  onFix?: ApplyFix
}) {
  const { cn, ui } = h()
  const [steps, setSteps] = useState<ReportStep[]>()
  const [meta, setMeta] = useState<{
    aborted?: string
    cancelled?: boolean
    reportError?: string
    flaky?: boolean
    retried?: number
    patched?: string[]
    pie?: GtPieInfo
    env?: GtEnvEvent[]
    checks?: RunChecks
    snapshot?: GtSnapshot
    events?: Record<string, GtEventTape>
  }>({})
  const [error, setError] = useState('')
  const [onlyBad, setOnlyBad] = useState(false)
  const [phaseOpen, setPhaseOpen] = useState<Partial<Record<PhaseKey, boolean>>>({})
  const [folds, setFolds] = useState<Record<string, boolean>>({})
  const [seek, setSeek] = useState<{ id: string; n: number }>()
  const [flash, setFlash] = useState<string>()
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    setSteps(undefined)
    setMeta({})
    setError('')
    setPhaseOpen({})
    setFolds({})
    setOnlyBad(false)
    if (!runId || active) return
    let off = false
    loadRunReport(project, runId, !!disk)
      .then((r) => {
        if (off) return
        setSteps(r.steps)
        setMeta({
          ...(r.outcome === 'aborted' && { aborted: r.abortedReason ?? '', cancelled: r.cancelled }),
          reportError: r.reportError,
          ...(r.outcome === 'flaky' && { flaky: true }),
          retried: r.retried,
          patched: r.patched,
          pie: r.pie,
          env: r.environment,
          checks: checksOf(r),
          snapshot: r.snapshot,
          events: r.events,
        })
      })
      .catch((e: Error) => !off && setError(e.message))
    return () => {
      off = true
    }
  }, [project, runId, active, disk])
  // 「定位」：段和上级块展开后（这次渲染之后）再滚过去，闪一下
  useEffect(() => {
    if (!seek) return
    box.current?.querySelector(`[data-gt-row="${seek.id}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' })
    setFlash(seek.id)
    const tm = setTimeout(() => setFlash(undefined), 1500)
    return () => clearTimeout(tm)
  }, [seek])

  if (!runId)
    return <p className="ue:p-4 ue:text-footnote ue:text-subtle">{t('还没在这里跑过：跑完后这里是这次运行的报告')}</p>
  if (active) return <p className="ue:p-4 ue:text-footnote ue:text-subtle">{t('跑完后出报告；跑着时看「运行记录」')}</p>
  if (error)
    return (
      <div className="ue:p-4">
        <ErrorText>{error}</ErrorText>
      </div>
    )
  if (!steps)
    return (
      <div className="ue:flex ue:justify-center ue:p-6 ue:text-subtle">
        <Loader2 className="ue:h-4 ue:w-4 ue:animate-spin" />
      </div>
    )
  // 附带 GM 外面包的那层（<路径>#hooks）不列：主步骤和每条附带 GM 各有一条记录
  // 被后面那次重做取代的失败（GameTest 2.13.0 现场重试、2.21.0 起 onFail: retry）也不列：结论按最后那次算，行上标「重试过 N 次」
  const list = steps.filter((s) => !String(s.path ?? '').endsWith('#hooks') && !s.superseded)
  // 按列出来的步骤数（块那一行、循环里的重复不算），和卡片标题行的「失败 N 步」一致
  const listed = listedSteps(list)
  const failed = listed.filter((s) => s.status === 'failed' && !s.warn).length
  const warned = list.filter((s) => s.warn).length
  // 游戏中途被停（GameTest 2.10.0）、人按了停止（2.21.0 的 cancelled）只有报告顶层知道，每步记录里看不出来
  // 时好时坏（GameTest 2.13.0）：失败后重跑才过，每步记录看着全通过，只有报告顶层知道
  const stopped = meta.aborted !== undefined
  const outcome = stopped ? (meta.cancelled ? 'cancelled' : 'aborted') : meta.flaky ? 'flaky' : outcomeOf(list)
  const fix = outcome === 'failed' ? fixOf(list) : undefined
  const firstBad = list.find((s) => s.status === 'failed' && !s.warn)
  const groups = groupPhases(list, {
    live: false,
    totals: doc && {
      setup: doc.setup?.length ?? 0,
      steps: doc.steps?.length ?? 0,
      teardown: doc.teardown?.length ?? 0,
    },
  })
  // 被停时失败的那步是被打断的：不算失败、不进「失败的 N 步」
  const bad = (s: ReportStep) => s.status === 'failed' && !s.warn && !stopped
  const fails: FailItem[] = outcome === 'failed' ? failItems(groups, bad, doc) : []
  // 段默认展开哪些：卡片里只展开出了问题的段（通过的收起，卡片矮）；GameTest 页地方大，全展开
  const isOpen = (g: PhaseGroup<ReportStep>) =>
    phaseOpen[g.phase] ?? (!inCard || ['failed', 'blocked', 'warned'].includes(g.state))
  const locate = (id: string) => {
    const [phase, at] = id.split(':') as [PhaseKey, string]
    const g = groups.find((x) => x.phase === phase)
    setPhaseOpen((o) => ({ ...o, [phase]: true }))
    if (g)
      setFolds((f) => ({
        ...f,
        ...Object.fromEntries(ancestorsOf(g.rows, Number(at)).map((a) => [`${phase}:${a}`, false])),
      }))
    setSeek((s) => ({ id, n: (s?.n ?? 0) + 1 }))
  }
  const ctx = {
    doc,
    project,
    onSelect,
    aborted: stopped,
    bad,
    onlyBad: onlyBad && fails.length > 0,
    folds,
    setFold: (id: string, c: boolean) => setFolds((f) => ({ ...f, [id]: c })),
    flash,
  }
  const stepName = (p: string) => {
    const s = list.find((x) => x.path === p)
    return s ? recordName(doc, s) : p
  }
  return (
    <div ref={box} data-gt-report={outcome} className="ue:flex ue:flex-col">
      {!inCard && (
        <ReportVerdict
          v={verdictOf({
            outcome,
            failed,
            warned,
            total: listed.length,
            firstBad,
            aborted: meta.aborted,
            retried: meta.retried,
            doc,
          })}
          firstBad={outcome === 'failed' || outcome === 'blocked' ? firstBad : undefined}
          doc={doc}
          onRerun={onRerun}
          actions={<FixAction fix={fix} onFix={onFix} />}
          seed={meta.checks?.seedFixed ? undefined : meta.checks?.seed}
        />
      )}
      {inCard && stopped && (
        <p
          className={cn(
            'ue:mx-3 ue:mt-2 ue:rounded-md ue:px-3 ue:py-2 ue:text-footnote ue:text-fg',
            meta.cancelled ? 'ue:bg-sel/60' : 'ue:bg-warning/10',
          )}
        >
          {meta.aborted || (meta.cancelled ? t('已停止') : t('游戏被停止'))}
          <span className="ue:block ue:text-subtle">
            {meta.cancelled ? t('不算失败，不会自动重跑') : t('不代表脚本有错：直接重跑，预备段会自动重开游戏')}
          </span>
        </p>
      )}
      {meta.reportError && (
        <p className="ue:mx-3 ue:mt-2 ue:rounded-md ue:bg-warning/10 ue:px-3 ue:py-2 ue:text-footnote ue:text-fg">
          {/* GameTest 给的原因自己以「报告没存下来：」开头，去掉才不会说两遍 */
            t('这次的报告没存下来：{why}', { why: meta.reportError.replace(/^报告没存下来：/, '') })}
          <span className="ue:block ue:text-subtle">{t('现在还能看，关掉编辑器就没了')}</span>
        </p>
      )}
      {inCard && outcome === 'blocked' && firstBad && (
        <p className="ue:mx-3 ue:mt-2 ue:rounded-md ue:bg-warning/10 ue:px-3 ue:py-2 ue:text-footnote ue:text-fg">
          <span className="ue:font-medium ue:text-warning">{firstBad.title || firstBad.note || firstBad.action}</span>
          {firstBad.message && ` · ${firstBad.message}`}
          <span className="ue:block ue:text-subtle">{t('先补上前置（配置、资源、环境）再跑，不要改测试脚本')}</span>
        </p>
      )}
      <FailList items={fails} onLocate={locate} />
      {(outcome === 'failed' || outcome === 'flaky' || !!meta.patched?.length) && (
        <FailTriage
          project={project}
          runId={runId}
          fix={fix}
          firstBad={firstBad}
          steps={list}
          history={history}
          disk={disk}
          patched={meta.patched}
          onFix={onFix}
        />
      )}
      {meta.checks && <RunChecksLine checks={meta.checks} />}
      {meta.pie?.pie && meta.pie.pie !== 'reused' && <PieLine pie={meta.pie} />}
      {meta.snapshot && <SnapshotLine project={project} snapshot={meta.snapshot} />}
      {(!!meta.env?.length || fails.length > 0) && (
        <div className="ue:flex ue:min-w-0 ue:items-start ue:gap-3 ue:px-3.5 ue:pt-2 ue:pb-2">
          {meta.env?.length ? <EnvTimeline events={meta.env} stepName={stepName} /> : <span className="ue:flex-1" />}
          {fails.length > 0 && (
            <ui.Segmented
              size="sm"
              label={t('列哪些步骤')}
              value={onlyBad ? 'bad' : 'all'}
              onChange={(v: string) => setOnlyBad(v === 'bad')}
              options={[
                { id: 'all', label: t('全部步骤') },
                { id: 'bad', label: t('只看失败') },
              ]}
            />
          )}
        </div>
      )}
      {meta.events && <EventTapes project={project} tapes={meta.events} stepName={stepName} />}
      {groups.map((g) => (
        <ReportPhase
          key={g.phase}
          g={g}
          open={isOpen(g) || (ctx.onlyBad && g.state === 'failed')}
          onToggle={() => setPhaseOpen((o) => ({ ...o, [g.phase]: !isOpen(g) }))}
          ctx={ctx}
        />
      ))}
    </div>
  )
}

/** 「失败的 N 步」：每段里最具体的失败步骤，带段 › 上级块的路径 */
function failItems(groups: PhaseGroup<ReportStep>[], bad: (s: ReportStep) => boolean, doc?: GtScript): FailItem[] {
  return groups.flatMap((g) =>
    failedLeaves(g.rows, bad).map((i) => {
      const s = g.rows[i].step
      return {
        id: `${g.phase}:${i}`,
        crumbs: [PHASE_TITLE[g.phase](), ...ancestorsOf(g.rows, i).map((a) => reportRowName(g.rows[a], doc))],
        title: reportRowName(g.rows[i], doc),
        message: s?.message,
        ms: s?.durationMs,
      }
    }),
  )
}

/** 预备段「确保游戏在跑」做了什么：沿用 / 开了 / 重开（原因） */
function PieLine({ pie }: { pie: GtPieInfo }) {
  const what =
    pie.pie === 'reused'
      ? t('沿用已在跑的游戏')
      : pie.pie === 'started'
        ? t('游戏没在跑，自动开了')
        : pie.pie === 'restarted'
          ? t('自动重开了游戏')
          : pie.pie === 'game'
            ? t('在独立游戏进程里跑')
            : pie.pie
  return (
    <p className="ue:px-4 ue:pb-2 ue:text-caption ue:text-subtle">
      {t('游戏：{what}', { what: what ?? '' })}
      {pie.why && `（${pie.why}）`}
      {pie.ms !== undefined && pie.pie !== 'reused' && ` · ${ms(pie.ms)}`}
    </p>
  )
}

/** 报告里随机种子、时间缩放、界面规范自动检查（GameTest 2.13.0）：都没有时不占地方 */
const checksOf = (r: GtRunReport): RunChecks | undefined =>
  r.seed === undefined && r.timeScale === undefined && !r.uiLint
    ? undefined
    : { seed: r.seed, seedFixed: r.seedFixed, timeScale: r.timeScale, uiLint: r.uiLint }
