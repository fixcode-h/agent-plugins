import { useEffect, useState } from 'react'
import type { GtPath, GtScript } from '../../../../shared/gt-script/index.ts'
import { h, t } from '../../../host.ts'
import type { GtHistoryRun } from '../gt-step-history.ts'
import { RunHistory } from './RunHistory.tsx'
import { RunLogList } from './RunLogList.tsx'
import { RunReport } from './RunReport.tsx'
import type { StepTry } from './step-try.ts'
import { StepResult } from './StepResult.tsx'
import type { DebugApi } from './use-debug.ts'
import type { ApplyFix } from './FixCandidates.tsx'
import { VarsTable } from './VarsTable.tsx'

/** 右栏里运行相关的三页（检查器那一页由外壳画） */
export type RunTab = 'step' | 'report' | 'history'

/**
 * 编辑页右栏运行相关的三页（全面审视 U2：右栏只有一层页签「检查器 · 这一步 · 报告 · 历史」，页签在外壳 GtEditor）：
 * - 这一步：检查器里「只做这一步」的结果；暂停时下面接「此刻的变量」（以前单独一页「变量」+ 底部常驻一块，不暂停时是空的）
 * - 报告：顶部切「按段 / 按时间」，按时间就是原来的「运行记录」页；跑着时默认按时间，跑完按段
 * - 历史：这个脚本最近几次运行，点一次看那次的报告
 * （GameTest 页左栏「最近运行」里点一次，也是打开这个脚本并在这里看那次的报告）
 */
export function RunPanel({
  project,
  doc,
  debug,
  onSelect,
  tab,
  onTab,
  history,
  open,
  disk,
  step,
  onRerun,
  onFix,
}: {
  project: string
  doc?: GtScript
  debug: DebugApi
  onSelect: (p: GtPath) => void
  tab: RunTab
  onTab: (t: RunTab) => void
  /** 这个脚本最近几次运行（gt.history）；旧 GameTest 没有时 undefined */
  history?: GtHistoryRun[]
  /** 外面要看的那次运行（左栏「最近运行」里点的）：n 每点一次加 1，同一次再点也会切过来 */
  open?: { runId: string; n: number }
  disk?: boolean
  /** 「只做这一步」的结果 */
  step?: { res?: StepTry; busy?: boolean; n: number }
  /** 报告结论条上的「重跑」 */
  onRerun?: () => void
  /** 报告里套用失败候选 */
  onFix?: ApplyFix
}) {
  const { ui } = h()
  // 报告页看的哪一次：没挑过就是这次编辑里最近跑的那次，再没有就是历史里最新的
  const [picked, setPicked] = useState(open?.runId)
  const { flow } = debug
  // 报告按段（报告）还是按时间（运行记录）：跑着时看按时间滚动的记录，跑完换回按段
  const [byTime, setByTime] = useState(flow.active)
  useEffect(() => {
    if (open) setPicked(open.runId)
  }, [open])
  useEffect(() => {
    // 开跑了：报告换回这次，按时间看；跑完换回按段
    if (flow.active) setPicked(undefined)
    setByTime(flow.active)
  }, [flow.active])
  const runId = picked ?? flow.runId ?? history?.[0]?.runId
  const live = flow.active && runId === flow.runId
  // 「按时间」是这次打开页面后跑的运行记录：还没跑过时只有按段的报告，不给一个点了只看到「还没有记录」的开关
  const hasLog = debug.log.entries.length > 0
  const showTime = byTime && hasLog
  return (
    <div className="ue:flex ue:h-full ue:min-h-0 ue:flex-col">
      {tab === 'report' && hasLog && (
        <div className="ue:flex ue:items-center ue:gap-2 ue:border-b ue:border-line ue:px-3 ue:py-1.5">
          <ui.Segmented
            size="sm"
            label={t('报告怎么看')}
            value={showTime ? 'time' : 'phase'}
            onChange={(v: string) => setByTime(v === 'time')}
            options={[
              { id: 'phase', label: t('按段') },
              { id: 'time', label: t('按时间') },
            ]}
          />
        </div>
      )}
      <div className="ue:min-h-0 ue:flex-1 ue:overflow-auto">
        {tab === 'step' && (
          <StepResult project={project} doc={doc} res={step?.res} busy={step?.busy} onSelect={onSelect} />
        )}
        {tab === 'report' &&
          (showTime ? (
            <RunLogList doc={doc} entries={debug.log.entries} running={flow.active} onSelect={onSelect} />
          ) : (
            <RunReport
              project={project}
              runId={runId}
              active={live}
              doc={doc}
              onSelect={onSelect}
              disk={disk}
              onRerun={onRerun}
              history={history}
              onFix={onFix}
            />
          ))}
        {tab === 'history' && (
          <RunHistory
            runs={history}
            current={runId}
            onOpen={(id) => {
              setPicked(id)
              setByTime(false)
              onTab('report')
            }}
          />
        )}
      </div>
      {/* 此刻的变量只在暂停时有值（P6）：不暂停时不占地方 */}
      {flow.paused && (tab === 'step' || tab === 'report') && (
        <section className="ue:max-h-[45%] ue:shrink-0 ue:overflow-auto ue:border-t ue:border-line">
          <h3 className="ue:px-4 ue:pt-2.5 ue:text-caption ue:text-subtle">{t('此刻的变量')}</h3>
          <VarsTable doc={doc} vars={debug.vars} full />
        </section>
      )}
    </div>
  )
}
