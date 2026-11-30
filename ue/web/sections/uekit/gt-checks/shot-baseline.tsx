import { Check } from 'lucide-react'
import { ppost, useAction, useLoad } from '../../../api.ts'
import { h, t } from '../../../host.ts'
import { pct } from './shot-parts.tsx'

/** 基线旁边 .log.jsonl 的一条（GameTest 2.13.0 shot.match 每比一次追加；面板「接受」也记一条） */
export interface BaselineLog {
  at: string
  ok?: boolean
  created?: boolean
  accepted?: boolean
  ratio?: number
  current?: string
  diff?: string
}

interface BaselineInfo {
  exists: boolean
  mtime?: string
  log: BaselineLog[]
  variants: { file: string; size: string; lang: string; mtime: string }[]
}

/** 把一次运行截的图设成基线（复制文件，面板服务端 gt-baselines.ts），成功后 onDone 让调用方换图 */
export function useAcceptBaseline(project: string, onDone: () => void) {
  const { busy, run } = useAction()
  const accept = (baseline: string, from: string) =>
    run(from, async () => {
      await ppost(project, 'ext/gt/baseline', { action: 'accept', baseline, from })
      h().toast.success(t('已设为基线，下次按它比'))
      onDone()
    })
  return { busy, accept }
}

export function useBaselineInfo(project: string, baseline: string | undefined, rev: number) {
  return useLoad(
    () =>
      baseline
        ? ppost<BaselineInfo>(project, 'ext/gt/baseline', { action: 'log', baseline })
        : Promise.resolve(undefined),
    [project, baseline, rev],
  )
}

const when = (iso: string) => {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  const today = new Date()
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  if (d.toDateString() === today.toDateString()) return t('今天 {t}', { t: hm })
  return `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${hm}`
}

/**
 * 「最近几次差异」（效果图 4 左下）：每次比的时间、差异比例（超了容差标红）、存成 / 接受为基线的记一句；
 * 没通过、截图还在的那次可以直接「接受为新基线」
 */
export function BaselineHistory({
  log,
  tolerance,
  baseline,
  busy,
  onAccept,
  shown,
}: {
  log: BaselineLog[]
  tolerance: number
  baseline: string
  busy: string
  onAccept: (baseline: string, from: string) => void
  /** 上面「设为基线」已经给了的那张图：这里不再重复一个按钮 */
  shown?: string
}) {
  const { ui, cn } = h()
  if (!log.length) return <p className="ue:text-caption ue:text-subtle">{t('还没有比过')}</p>
  return (
    <ul className="ue:flex ue:flex-col">
      {log.slice(0, 8).map((x, i) => {
        const over = typeof x.ratio === 'number' && x.ratio > tolerance
        return (
          <li key={x.at + i} className="ue:flex ue:min-h-7 ue:items-center ue:gap-2 ue:text-footnote">
            <span className="ue:w-24 ue:shrink-0 ue:font-mono ue:text-caption ue:text-muted">{when(x.at)}</span>
            <span
              className={cn(
                'ue:w-12 ue:shrink-0 ue:font-mono ue:text-caption',
                over ? 'ue:text-danger' : 'ue:text-success',
              )}
            >
              {x.created || x.accepted ? '–' : pct(x.ratio)}
            </span>
            <span className="ue:min-w-0 ue:flex-1 ue:truncate ue:text-caption ue:text-subtle">
              {x.created ? t('存为基线') : x.accepted ? t('接受为基线') : x.ok ? t('通过') : t('超过容差')}
            </span>
            {!x.ok && x.current && x.current !== shown && (
              <ui.Button size="sm" variant="secondary" disabled={!!busy} onClick={() => onAccept(baseline, x.current!)}>
                <Check className="ue:h-3.5 ue:w-3.5" />
                {t('接受为新基线')}
              </ui.Button>
            )}
          </li>
        )
      })}
    </ul>
  )
}
