import { GitCompare, Loader2 } from 'lucide-react'
import { useState } from 'react'
import { compareLast, type CmpResult, type CmpRow } from '../../../../shared/gt-run/compare-last.ts'
import { h, t } from '../../../host.ts'
import { ErrorText } from '../../../ui.tsx'
import type { GtHistoryRun } from '../gt-step-history.ts'
import { durText } from '../gt-rows/tree-view.ts'
import { loadRunReport, type GtStep } from '../gt-run/types.ts'

const CHANGE: Record<CmpRow['change'], () => string> = {
  failed: () => t('上次通过，这次失败'),
  new: () => t('上次没有这一步'),
  missing: () => t('这次没跑到'),
  slower: () => t('变慢了'),
  same: () => '',
}

/**
 * 和上次通过对比（全面审视 T3）：这次失败了，找这个脚本最近一次通过的运行，按步骤对一遍——
 * 第一个不一样的步骤、上次通过这次失败的、明显变慢的。点开才读上次的报告；历史里没通过过时不出现
 */
export function CompareLast({
  project,
  runId,
  history,
  disk,
  steps,
}: {
  project: string
  runId: string
  history?: GtHistoryRun[]
  disk?: boolean
  steps: GtStep[]
}) {
  const { ui } = h()
  const [res, setRes] = useState<CmpResult>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const last = history?.find((r) => r.succeeded && r.runId !== runId && (!r.outcome || r.outcome === 'passed'))
  if (!last) return null
  const open = () => {
    setBusy(true)
    setError('')
    loadRunReport(project, last.runId, !!disk)
      .then((r) => setRes(compareLast(steps, r.steps)))
      .catch((e: Error) => setError(e.message))
      .finally(() => setBusy(false))
  }
  const when = last.startedAtUtc ? new Date(last.startedAtUtc).toLocaleString() : last.runId
  return (
    <div data-gt-compare className="ue:mx-3 ue:mt-2 ue:flex ue:flex-col ue:gap-1">
      {!res ? (
        <div className="ue:flex ue:items-center ue:gap-2">
          <ui.Button size="sm" variant="ghost" onClick={open} disabled={busy}>
            {busy ? (
              <Loader2 className="ue:h-3.5 ue:w-3.5 ue:animate-spin" />
            ) : (
              <GitCompare className="ue:h-3.5 ue:w-3.5" />
            )}
            {t('和上次通过对比（{w}）', { w: when })}
          </ui.Button>
          {error && <ErrorText>{error}</ErrorText>}
        </div>
      ) : (
        <div className="ue:rounded-lg ue:border ue:border-line ue:px-2.5 ue:py-2">
          <div className="ue:flex ue:items-center ue:gap-1.5 ue:text-footnote ue:text-fg">
            <GitCompare className="ue:h-3.5 ue:w-3.5 ue:text-accent" />
            {t('和上次通过（{w}）相比', { w: when })}
          </div>
          {!res.rows.length ? (
            <p className="ue:mt-1 ue:ml-5 ue:text-caption ue:text-subtle">{t('每一步的结果和用时都差不多')}</p>
          ) : (
            res.rows.map((r) => (
              <div
                key={r.key}
                data-gt-cmp={r.change}
                className="ue:mt-1 ue:ml-5 ue:flex ue:min-w-0 ue:items-center ue:gap-2 ue:text-caption"
              >
                <span className="ue:min-w-0 ue:flex-1 ue:truncate ue:text-fg">
                  {r.name}
                  {r === res.firstDiff && <span className="ue:ml-1.5 ue:text-accent">{t('第一个不一样的')}</span>}
                </span>
                <span className={r.change === 'failed' ? 'ue:shrink-0 ue:text-danger' : 'ue:shrink-0 ue:text-muted'}>
                  {CHANGE[r.change]()}
                </span>
                {(r.change === 'slower' || r.change === 'failed') && (
                  <span className="ue:shrink-0 ue:font-mono ue:text-subtle">
                    {durText(r.last?.durationMs)} → {durText(r.now?.durationMs)}
                  </span>
                )}
              </div>
            ))
          )}
        </div>
      )}
    </div>
  )
}
