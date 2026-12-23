import { ChevronDown, ChevronRight, CircleX, ExternalLink, FlaskConical, Play } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { ToolCardProps } from '../../../sdk/web.ts'
import { op, ppost } from '../api.ts'
import { h, t } from '../host.ts'
import { mergeJobEvent } from '../sections/uekit/gt-batch.ts'
import { RunReport } from '../sections/uekit/gt-debug/RunReport.tsx'
import { loadJob, loadRunReport, type GtJob } from '../sections/uekit/gt-run/types.ts'
import { useExtEvents } from '../sections/uekit/ListCol.tsx'
import { Badge, type Tone } from '../ui.tsx'
import { gametestRoute, runSub } from './link.ts'
import { useRunSibling } from './siblings.ts'
import { phaseProgress, runPhase, runResult, runTarget, tallyOf, type RunPhase, type RunTally } from './state.ts'
import { LivePhases, type GtOutline } from './LivePhases.tsx'
import { GameLine } from './GameLine.tsx'
import { PHASE_TITLE } from '../sections/uekit/gt-rows/phases.ts'
import { durText } from '../sections/uekit/gt-rows/tree-view.ts'

const PHASE: Record<RunPhase, { tone: Tone; label: () => string }> = {
  starting: { tone: 'run', label: () => t('启动中') },
  running: { tone: 'run', label: () => t('运行中') },
  paused: { tone: 'warn', label: () => t('已暂停') },
  passed: { tone: 'ok', label: () => t('通过') },
  failed: { tone: 'danger', label: () => t('失败') },
  blocked: { tone: 'warn', label: () => t('前置不满足') },
  aborted: { tone: 'warn', label: () => t('游戏被停止') },
  cancelled: { tone: 'muted', label: () => t('已停止') },
  error: { tone: 'danger', label: () => t('没跑起来') },
  unknown: { tone: 'muted', label: () => t('已结束') },
}

/** 打开卡片时向作业要最近这么多步（之后靠推送接上）：分段显示要看得到前面几段 */
const LIVE_STEPS = 50

/**
 * 对话里 Agent 调 ue_gametest action=run 那一行下面的卡片（用户 2026-11-26：要看得出 Agent 跑了哪个脚本、跑得怎样）。
 * 收起时一行：脚本、状态、跑到第几步；展开：跑着时列最近几步（gt.job 推送，不轮询），跑完后是和 GameTest 页同一份报告（RunReport）。
 * 「在 GameTest 页打开」跳到那个脚本并在右栏打开这次运行
 */
export function GtToolCard({ args, output, running, failed, projectId }: ToolCardProps) {
  const { hooks } = h()
  const nav = hooks.useNav()
  const target = runTarget(args)
  const res = runResult(output)
  const [job, setJob] = useState<GtJob>()
  const [tally, setTally] = useState<RunTally>()
  // 人点过的按人点的；没点过时跑着展开、跑完收起（用户 2026-11-30）
  const [manual, setManual] = useState<boolean>()
  const [outline, setOutline] = useState<GtOutline>()
  const project = projectId ?? ''

  // 打开对话时这次运行可能早就跑完、或者还在跑：查一次作业现状，之后靠推送；推送断过又连上、还没跑完的再查一次
  const [asked, setAsked] = useState(0)
  useEffect(() => {
    if (!project || !res.runId) return
    let off = false
    const runId = res.runId
    loadJob(project, LIVE_STEPS)
      .then(async (j) => {
        if (off) return
        if (j.runId === runId) return setJob(j)
        // 作业已经是别的运行了：这次早跑完了，读一次报告定通过没有；断开前还显示着「运行中」的，读不到报告也要收掉
        const r = await loadRunReport(project, runId, false).catch(() => undefined)
        if (off) return
        setJob(undefined)
        if (r) setTally(tallyOf(r.steps, r.outcome, r.cancelled))
      })
      .catch(() => undefined)
    return () => {
      off = true
    }
  }, [project, res.runId, asked])
  useExtEvents(
    project,
    (e) => {
      if (e.event !== 'gt.job') return
      const j = e as unknown as GtJob & { lastStep?: GtJob['steps'][number] }
      if (j.runId && j.runId === res.runId) setJob((old) => mergeJobEvent(old, j))
    },
    // 跑完的不查：翻历史时一屏好几张卡片
    () => job?.busy && setAsked((n) => n + 1),
  )

  // 展开跑着的卡片时读一次脚本的三段顶层步骤：没跑到的步骤也列出来（读不到就只列跑过的）
  const phase = runPhase({ calling: running, failed, error: res.error, runId: res.runId, job, tally })
  const live = phase === 'running' || phase === 'starting' || phase === 'paused'
  // 同一个脚本在这段对话里跑了好几次（P7）：编号「第 N 次」，前面几次标「后面又跑过」并淡一点，失败行也不再单独占一行
  const sib = useRunSibling(project && target.scenario ? `${project}|${target.scenario}` : undefined)
  const superseded = !!sib && sib.nth < sib.count && !live
  const open = manual ?? live
  const wantOutline = open && !!project && !!target.scenario && !outline
  useEffect(() => {
    if (!wantOutline) return
    let off = false
    ppost<GtOutline>(project, 'ext/gt/outline', { scenario: target.scenario })
      .then((o) => !off && setOutline(o))
      .catch(() => !off && setOutline({}))
    return () => {
      off = true
    }
  }, [wantOutline, project, target.scenario])

  // 跑完了：步数按报告里列出来的步骤数（循环轮询同一步只算一次），不用作业的记录条数（用户 2026-11-30：8 条「查交互物实例 ID」把步数撑大）
  const finished = !!job && !live && phase !== 'error' && phase !== 'unknown'
  useEffect(() => {
    if (!finished || !project || !res.runId || tally) return
    let off = false
    loadRunReport(project, res.runId, false)
      .then((r) => !off && setTally(tallyOf(r.steps, r.outcome, r.cancelled)))
      .catch(() => undefined)
    return () => {
      off = true
    }
  }, [finished, project, res.runId, tally])
  const total = job?.planned ?? res.planned
  const done = (live ? job?.total : (tally?.total ?? job?.total)) ?? 0
  const failedSteps = live ? job?.failed : (tally?.failed ?? job?.failed)
  // 停在 to / through 上：从停住的地方接着跑，游戏现场不动（碰杯复盘 O6）
  const resume = () => op(project, 'gt.debug', { action: 'resume' }).catch((e: Error) => h().toast.error(e.message))
  const progress = live ? phaseProgress(job) : undefined
  const goPage = () =>
    target.scenario &&
    nav.go({ page: 'plugin', id: 'ue', sub: 'main', msg: gametestRoute(project, runSub(target.scenario, res.runId)) })

  return (
    <div
      data-gt-tool-card={phase}
      data-gt-superseded={superseded || undefined}
      className={superseded && !open ? 'ue:text-footnote ue:opacity-70' : 'ue:text-footnote'}
    >
      <div className="ue:flex ue:min-w-0 ue:items-center ue:gap-2 ue:px-2.5 ue:py-1.5">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setManual(!open)}
          className="ue:flex ue:min-w-0 ue:flex-1 ue:items-center ue:gap-2 ue:text-left"
        >
          {open ? (
            <ChevronDown className="ue:h-3.5 ue:w-3.5 ue:shrink-0 ue:text-subtle" />
          ) : (
            <ChevronRight className="ue:h-3.5 ue:w-3.5 ue:shrink-0 ue:text-subtle" />
          )}
          <FlaskConical className="ue:h-3.5 ue:w-3.5 ue:shrink-0 ue:text-muted" />
          <span className="ue:shrink-0 ue:text-muted">GameTest</span>
          <span className="ue:min-w-0 ue:truncate ue:font-mono ue:text-fg" title={target.scenario ?? target.label}>
            {target.label || t('临时步骤')}
          </span>
          {sib && <span className="ue:shrink-0 ue:text-subtle">{t('第 {n} 次', { n: sib.nth })}</span>}
          <Badge tone={PHASE[phase].tone}>{PHASE[phase].label()}</Badge>
          {superseded && <span className="ue:shrink-0 ue:text-subtle">{t('后面又跑过')}</span>}
          {total !== undefined && (live || job || tally) && (
            <span className="ue:shrink-0 ue:text-subtle">
              {progress ??
                (live
                  ? // 没有分段进度时 done 是记录条数：循环、子脚本、重试的记录会超过计划步数，超了就不写分母（不出现「第 107/51 步」）
                    done > total
                    ? t('第 {n} 步', { n: done })
                    : t('第 {n}/{m} 步', { n: done, m: total })
                  : t('{n} 步', { n: done || total }))}
              {/* 被停时那一步是被打断的、不是失败，不报「失败 N 步」 */}
              {phase !== 'aborted' &&
                phase !== 'cancelled' &&
                !!failedSteps &&
                ` · ${t('失败 {n} 步', { n: failedSteps })}`}
              {!live && tally?.ms !== undefined && ` · ${t('用时 {d}', { d: durText(tally.ms) })}`}
            </span>
          )}
        </button>
        {phase === 'paused' && project && (
          <button
            type="button"
            data-gt-resume
            onClick={() => void resume()}
            className="ue:flex ue:shrink-0 ue:items-center ue:gap-1 ue:text-accent ue:hover:text-fg"
          >
            <Play className="ue:h-3 ue:w-3" /> {t('从这里继续')}
          </button>
        )}
        {target.scenario && project && (
          <button
            type="button"
            onClick={goPage}
            className="ue:flex ue:shrink-0 ue:items-center ue:gap-1 ue:text-subtle ue:hover:text-fg"
          >
            <ExternalLink className="ue:h-3 ue:w-3" /> {t('在 GameTest 页打开')}
          </button>
        )}
      </div>
      {/* 跑着、或游戏被停的时候才显示：跑完以后游戏怎样和这次运行没关系了（报告里有当时的情况） */}
      {(live || phase === 'aborted') && <GameLine game={job?.game} />}
      {/* 收起时失败多留一行：第一个失败的步骤和原因，不用点开就知道坏在哪 */}
      {!open && !live && !superseded && tally?.first && (
        <button
          type="button"
          data-gt-first-fail
          onClick={() => setManual(true)}
          className="ue:flex ue:w-full ue:min-w-0 ue:items-center ue:gap-2 ue:pr-2.5 ue:pb-1.5 ue:pl-8 ue:text-left ue:text-caption"
        >
          <CircleX className="ue:h-3.5 ue:w-3.5 ue:shrink-0 ue:text-danger" />
          <span className="ue:flex ue:shrink-0 ue:items-center ue:gap-1 ue:text-subtle">
            {[PHASE_TITLE[tally.first.phase](), ...tally.first.blocks].map((c, i) => (
              <span key={i} className="ue:flex ue:items-center ue:gap-1">
                {c}
                <ChevronRight className="ue:h-3 ue:w-3 ue:opacity-60" />
              </span>
            ))}
            <span className="ue:text-fg">{tally.first.title}</span>
          </span>
          <span className="ue:min-w-0 ue:flex-1 ue:truncate ue:text-danger">{tally.first.message}</span>
          {tally.failed > 1 && (
            <span className="ue:shrink-0 ue:text-subtle">{t('还有 {n} 步', { n: tally.failed - 1 })}</span>
          )}
        </button>
      )}
      {open && (
        <div className="ue:border-t ue:border-line">
          {res.error ? (
            <p className="ue:px-3 ue:py-2 ue:text-danger">{res.error}</p>
          ) : live ? (
            <LivePhases job={job} outline={outline} />
          ) : res.runId && project ? (
            <div className="ue:max-h-[32rem] ue:overflow-auto">
              <RunReport project={project} runId={res.runId} active={false} onSelect={() => undefined} inCard />
            </div>
          ) : (
            <p className="ue:px-3 ue:py-2 ue:text-subtle">{t('没有这次运行的记录')}</p>
          )}
        </div>
      )}
    </div>
  )
}
