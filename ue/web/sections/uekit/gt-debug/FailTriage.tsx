import { Wand2 } from 'lucide-react'
import type { GtFix } from '../../../../shared/gt-run/fix.ts'
import { h, t } from '../../../host.ts'
import type { GtStep } from '../gt-run/types.ts'
import type { GtHistoryRun } from '../gt-step-history.ts'
import { CompareLast } from './CompareLast.tsx'
import { FixCandidates, type ApplyFix } from './FixCandidates.tsx'
import { Replay, replayOf } from './Replay.tsx'

/**
 * 报告里失败那一块（全面审视包 C）：为什么失败、屏上候选（能套用）、失败前回放、和上次通过对比，按这个顺序排在「失败的 N 步」下面。
 * 只在失败（含时好时坏）时出现；各块没数据时自己不占地方（旧 GameTest 没有分诊和回放）
 */
export function FailTriage({
  project,
  runId,
  fix,
  firstBad,
  steps,
  history,
  disk,
  patched,
  onFix,
}: {
  project: string
  runId: string
  fix?: GtFix
  firstBad?: GtStep
  steps: GtStep[]
  history?: GtHistoryRun[]
  disk?: boolean
  patched?: string[]
  onFix?: ApplyFix
}) {
  const replay = replayOf(firstBad?.payload)
  return (
    <>
      {!!patched?.length && (
        <p className="ue:mx-3 ue:mt-2 ue:rounded-md ue:bg-warning/10 ue:px-3 ue:py-2 ue:text-footnote ue:text-fg">
          {t('这次在现场改过 {s} 才跑过', { s: patched.join('、') })}
          <span className="ue:block ue:text-subtle">{t('只说明改法对：改好脚本后从头再跑一次才算结论')}</span>
        </p>
      )}
      {fix && <FixCandidates fix={fix} onApply={onFix} />}
      {replay && (
        <div className="ue:mx-3 ue:mt-2">
          <Replay project={project} info={replay} />
        </div>
      )}
      <CompareLast project={project} runId={runId} history={history} disk={disk} steps={steps} />
    </>
  )
}

/** 结论条上的「套用推荐并从这步跑」：最像的那个候选（排第一）只命中一个时才给，免得一键换成会撞名的引用 */
export function FixAction({ fix, onFix }: { fix?: GtFix; onFix?: ApplyFix }) {
  const { ui } = h()
  const top = fix?.options[0]
  if (!top || !fix?.at || !onFix || (top.candidate.matches ?? 1) !== 1) return null
  return (
    <ui.Button size="sm" variant="secondary" onClick={() => onFix(top.edits, fix.at)}>
      <Wand2 className="ue:h-3.5 ue:w-3.5" />
      {t('套用推荐并从这步跑')}
    </ui.Button>
  )
}
