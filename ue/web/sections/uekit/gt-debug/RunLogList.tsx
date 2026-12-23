import { PauseCircle, Repeat, ShieldCheck } from 'lucide-react'
import type { GtPath, GtScript } from '../../../../shared/gt-script/index.ts'
import { h, t } from '../../../host.ts'
import { ms, StepIcon } from '../gt-run/step-parts.tsx'
import { guardTitle, stepName } from './lookup.ts'
import { clock, type LogEntry } from './run-log.ts'
import { StepWaitBar } from './StepTiming.tsx'

const RESULT: Record<string, string> = {
  passed: 'succeeded',
  failed: 'failed',
  already: 'already',
  skipped: 'skipped',
  warned: 'warned',
}

/**
 * 「运行记录」页（效果图 6）：按到达顺序一行一条，块里的缩进；守护触发的一条整行染底，它处理时做的步骤缩在下面。
 * 点一行在画布 / 列表里选中那一步。最新的在最下面，跑着时自动滚到底。
 * running：这次运行还在跑。已经跑完、却没等到「离开」推送的步骤（断开过）不再转圈
 */
export function RunLogList({
  doc,
  entries,
  running,
  onSelect,
}: {
  doc?: GtScript
  entries: LogEntry[]
  running: boolean
  onSelect: (p: GtPath) => void
}) {
  const { cn } = h()
  if (!entries.length)
    return <p className="ue:p-4 ue:text-footnote ue:text-subtle">{t('还没有记录：点「运行」后每进出一个节点记一条')}</p>
  return (
    <ol
      className="ue:flex ue:flex-col ue:py-1"
      ref={(el) => {
        // 新记录来了滚到底：人往上翻着看时（离底超过一屏）不打扰
        if (
          el?.parentElement &&
          el.parentElement.scrollHeight - el.parentElement.scrollTop < el.parentElement.clientHeight * 2
        )
          el.parentElement.scrollTop = el.parentElement.scrollHeight
      }}
    >
      {entries.map((e) => {
        // iter / pause 推送不带 step：用同一步进入时记下的
        const face = e.step ?? entries.find((x) => x.kind === 'step' && x.key === e.key && x.step)?.step
        const info = e.kind === 'guard' ? undefined : stepName(doc, { key: e.key, calls: e.calls, step: face })
        const title =
          e.kind === 'guard'
            ? t('守护「{g}」触发', { g: guardTitle(doc, e.key) })
            : e.kind === 'iter'
              ? t('{s} · 第 {n} 轮', { s: info!.title, n: (e.iter ?? 0) + 1 })
              : e.kind === 'pause'
                ? t('停在 {s}', { s: info!.title })
                : info!.title
        const icon =
          e.kind === 'guard' ? (
            <ShieldCheck
              className={cn('ue:h-3.5 ue:w-3.5', e.status === 'failed' ? 'ue:text-danger' : 'ue:text-success')}
            />
          ) : e.kind === 'iter' ? (
            <Repeat className="ue:h-3.5 ue:w-3.5 ue:text-run" />
          ) : e.kind === 'pause' ? (
            <PauseCircle className="ue:h-3.5 ue:w-3.5 ue:text-warning" />
          ) : (
            <StepIcon s={RESULT[e.status ?? '']} live={running && e.status === 'running'} />
          )
        return (
          <li key={e.n}>
            <button
              type="button"
              disabled={!info?.path}
              onClick={() => info?.path && onSelect(info.path)}
              style={{ paddingLeft: 16 + Math.min(e.depth, 6) * 14 }}
              // 内部 id 只在悬停时看
              title={e.kind === 'guard' ? undefined : e.key}
              className={cn(
                'ue:flex ue:w-full ue:items-start ue:gap-2 ue:py-1.5 ue:pr-4 ue:text-left',
                info?.path && 'ue:cursor-pointer ue:hover:bg-hover',
                e.kind === 'guard' && 'ue:bg-success/8',
                e.kind === 'pause' && 'ue:bg-warning/8',
              )}
            >
              <span className="ue:mt-0.5 ue:shrink-0">{icon}</span>
              <span className="ue:flex ue:min-w-0 ue:flex-1 ue:flex-col">
                <span className="ue:truncate ue:text-footnote ue:text-fg">{title}</span>
                {info?.sub && e.kind === 'step' && (
                  <span className="ue:truncate ue:font-mono ue:text-caption ue:text-subtle">{info.sub}</span>
                )}
              </span>
              <span className="ue:shrink-0 ue:font-mono ue:text-caption ue:text-subtle ue:tabular-nums">
                {/* 起步前等了多久（步间隔、UI 间隔）：浅色条 + 「等 1.0s」，逻辑步骤紧挨着起步时不画 */}
                <StepWaitBar timing={e.waitMs ? { delayMs: e.waitMs } : undefined} durationMs={e.ms} />
                {e.ms !== undefined ? ms(e.ms) : clock(e.at)}
              </span>
            </button>
          </li>
        )
      })}
    </ol>
  )
}
