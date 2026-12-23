import {
  CircleAlert,
  CircleCheck,
  CircleDashed,
  CircleMinus,
  CircleStop,
  CircleX,
  Layers,
  Loader2,
  X,
} from 'lucide-react'
import { OutcomeIcon } from './gt-run/outcome.tsx'
import { h, t } from '../../host.ts'
import { gameStoppedOf } from './gt-batch.ts'
import { ms } from './gt-run/step-parts.tsx'

/** 批量运行（gt.run tag= / scenarios=）的进度和结果：作业状态和 gt.job 事件里的 batch */
export interface GtBatchItem {
  scenario: string
  /** 按表跑的那一行（GameTest 2.13.0） */
  row?: string
  name?: string
  status: 'pending' | 'running' | 'passed' | 'failed' | 'error' | 'skipped' | string
  runId?: string
  message?: string
  /** 人按了停止的那个场景（GameTest 2.21.0，status 仍是 aborted） */
  cancelled?: boolean
  failedStep?: number
  durationMs?: number
}

export interface GtBatch {
  id: string
  label?: string
  active: boolean
  total: number
  current?: number
  passed: number
  failed: number
  /** 前置不满足的场景数（GameTest 2.8.0） */
  blocked?: number
  /** 没跑完就停了的场景数（GameTest 2.10.0）；其中 cancelled 个是人停的（2.21.0），其余是游戏没了 */
  aborted?: number
  cancelled?: number
  /** 失败后自动重跑才通过的场景数（GameTest 2.13.0，算不通过） */
  flaky?: number
  skipped?: number
  items?: GtBatchItem[]
}

function ItemIcon({ s, cancelled }: { s: string; cancelled?: boolean }) {
  if (cancelled) return <OutcomeIcon outcome="cancelled" className="ue:h-3.5 ue:w-3.5" />
  if (s === 'running') return <Loader2 className="ue:h-3.5 ue:w-3.5 ue:shrink-0 ue:animate-spin ue:text-warning" />
  if (s === 'passed') return <CircleCheck className="ue:h-3.5 ue:w-3.5 ue:shrink-0 ue:text-success" />
  if (s === 'failed' || s === 'error') return <CircleX className="ue:h-3.5 ue:w-3.5 ue:shrink-0 ue:text-danger" />
  // 时好时坏（GameTest 2.13.0）：重跑才过，算不通过
  if (s === 'flaky') return <OutcomeIcon outcome="flaky" className="ue:h-3.5 ue:w-3.5" />
  // 预备没通过（GameTest 2.8.0）：前置不满足，琥珀色，不算测试失败
  if (s === 'blocked' || s === 'aborted')
    return <CircleAlert className="ue:h-3.5 ue:w-3.5 ue:shrink-0 ue:text-warning" />
  if (s === 'skipped') return <CircleMinus className="ue:h-3.5 ue:w-3.5 ue:shrink-0 ue:text-subtle" />
  return <CircleDashed className="ue:h-3.5 ue:w-3.5 ue:shrink-0 ue:text-subtle" />
}

/**
 * GameTest 页右栏顶上的批量运行条：标签、第几个 / 共几个、通过和失败数、进度条；下面一行一个场景，
 * 点一行打开那个场景看它这次的每一步。跑着时右边是「停止」（整批取消），跑完了是关掉
 */
export function GtBatchBar({
  batch,
  onOpen,
  onStop,
  onClose,
}: {
  batch: GtBatch
  onOpen?: (scenario: string) => void
  onStop?: () => void
  onClose?: () => void
}) {
  const { ui, cn } = h()
  const items = batch.items ?? []
  const done = items.filter((x) => !['pending', 'running'].includes(x.status)).length
  const running = items.findIndex((x) => x.status === 'running')
  const gameStopped = gameStoppedOf(batch)
  return (
    <section className="ue:flex ue:max-h-[40%] ue:min-h-0 ue:shrink-0 ue:flex-col ue:border-b ue:border-line">
      <header
        className={cn(
          'ue:flex ue:flex-wrap ue:items-center ue:gap-x-3 ue:gap-y-1 ue:px-4 ue:py-2.5 ue:text-footnote',
          !batch.active && (batch.failed ? 'ue:bg-danger/7' : 'ue:bg-success/7'),
        )}
      >
        {batch.active ? (
          <Loader2 className="ue:h-4 ue:w-4 ue:shrink-0 ue:animate-spin ue:text-warning" />
        ) : (
          <Layers className="ue:h-4 ue:w-4 ue:shrink-0 ue:text-subtle" />
        )}
        <span className="ue:font-medium ue:text-fg">
          {batch.active
            ? t('批量运行 · 第 {n} / {m} 个', {
                n: Math.min((running >= 0 ? running : done) + 1, batch.total),
                m: batch.total,
              })
            : items.some((x) => x.row)
              ? t('按表跑完成 · {m} 行', { m: batch.total })
              : t('批量运行完成 · {m} 个场景', { m: batch.total })}
        </span>
        {batch.label && <span className="ue:truncate ue:font-mono ue:text-subtle">{batch.label}</span>}
        <span className="ue:text-success ue:tabular-nums">{t('通过 {n}', { n: batch.passed })}</span>
        {batch.failed > 0 && (
          <span className="ue:text-danger ue:tabular-nums">{t('失败 {n}', { n: batch.failed })}</span>
        )}
        {(batch.flaky ?? 0) > 0 && (
          <span className="ue:text-danger ue:tabular-nums">{t('时好时坏 {n}', { n: batch.flaky ?? 0 })}</span>
        )}
        {gameStopped > 0 && (
          <span className="ue:text-warning ue:tabular-nums">{t('游戏被停止 {n}', { n: gameStopped })}</span>
        )}
        {(batch.cancelled ?? 0) > 0 && (
          <span className="ue:text-muted ue:tabular-nums">{t('已停止 {n}', { n: batch.cancelled ?? 0 })}</span>
        )}
        {(batch.blocked ?? 0) > 0 && (
          <span className="ue:text-warning ue:tabular-nums">{t('前置不满足 {n}', { n: batch.blocked ?? 0 })}</span>
        )}
        {(batch.skipped ?? 0) > 0 && (
          <span className="ue:text-subtle ue:tabular-nums">{t('没跑 {n}', { n: batch.skipped ?? 0 })}</span>
        )}
        <div className="ue:h-1 ue:min-w-12 ue:flex-1 ue:overflow-hidden ue:rounded-full ue:bg-sel">
          <div
            className={cn('ue:h-full', batch.failed || batch.flaky ? 'ue:bg-danger' : 'ue:bg-run')}
            style={{ width: `${batch.total ? (done / batch.total) * 100 : 0}%` }}
          />
        </div>
        {batch.active
          ? onStop && (
              <ui.Button size="sm" variant="secondary" onClick={onStop}>
                <CircleStop className="ue:h-3.5 ue:w-3.5" /> {t('停止')}
              </ui.Button>
            )
          : onClose && <ui.IconButton icon={X} size="sm" label={t('关掉批量结果')} onClick={onClose} />}
      </header>
      {items.length > 0 && (
        <div className="ue:min-h-0 ue:overflow-auto">
          {items.map((x) => (
            <button
              // 按表跑时同一份脚本有很多行：按行区分
              key={`${x.scenario}#${x.row ?? ''}`}
              type="button"
              onClick={() => onOpen?.(x.scenario)}
              className="ue:grid ue:h-8 ue:w-full ue:cursor-pointer ue:grid-cols-[18px_minmax(0,1fr)_auto] ue:items-center ue:gap-2 ue:border-t ue:border-line/55 ue:px-4 ue:text-left ue:text-footnote ue:hover:bg-sel/50"
            >
              <ItemIcon s={x.status} cancelled={x.cancelled} />
              <span className="ue:flex ue:min-w-0 ue:items-center ue:gap-2">
                <span className="ue:truncate ue:text-fg">{x.name || x.scenario}</span>
                {x.row && <span className="ue:shrink-0 ue:font-mono ue:text-muted">{x.row}</span>}
                {x.message ? (
                  <span
                    className={cn(
                      'ue:min-w-0 ue:truncate',
                      x.cancelled
                        ? 'ue:text-muted'
                        : x.status === 'blocked' || x.status === 'aborted'
                          ? 'ue:text-warning'
                          : 'ue:text-danger',
                    )}
                  >
                    {x.status === 'blocked'
                      ? t('预备：{m}', { m: x.message })
                      : x.status === 'aborted' && !x.cancelled
                        ? t('游戏被停止：{m}', { m: x.message })
                        : x.failedStep
                          ? t('第 {n} 步：{m}', { n: x.failedStep, m: x.message })
                          : x.message}
                  </span>
                ) : (
                  x.name && <span className="ue:min-w-0 ue:truncate ue:font-mono ue:text-subtle">{x.scenario}</span>
                )}
              </span>
              <span className="ue:text-caption ue:text-subtle ue:tabular-nums">{ms(x.durationMs)}</span>
            </button>
          ))}
        </div>
      )}
    </section>
  )
}
