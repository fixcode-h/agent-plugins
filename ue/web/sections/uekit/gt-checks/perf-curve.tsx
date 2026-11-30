import { ppost, useLoad } from '../../../api.ts'
import { h, t } from '../../../host.ts'

interface CurveFile {
  points?: [number, number][]
  hitchMs?: number
}

/**
 * 帧时间曲线（效果图 4 右上）：读 run 目录的 perf-<名字>.json（GameTest 写的，每段取最大值，卡顿不会被平均掉），
 * 画成一条折线，卡顿门槛画虚线。只用主题变量的颜色，深浅色都跟着走
 */
export function PerfCurve({ project, file, limit }: { project: string; file: string; limit?: number }) {
  const r = useLoad(
    () => ppost<{ text: string }>(project, 'ext/gt/text', { file }).then((x) => JSON.parse(x.text) as CurveFile),
    [project, file],
  )
  const pts = r.data?.points ?? []
  if (r.error) return <p className="ue:text-caption ue:text-subtle">{t('曲线文件读不了：{e}', { e: r.error })}</p>
  if (!pts.length) return null
  const W = 320
  const H = 72
  const hitch = r.data?.hitchMs
  const top = Math.max(...pts.map((p) => p[1]), limit ?? 0, hitch ?? 0, 1) * 1.1
  const t0 = pts[0][0]
  const span = Math.max(pts[pts.length - 1][0] - t0, 1e-3)
  const x = (s: number) => ((s - t0) / span) * W
  const y = (v: number) => H - (v / top) * H
  const line = pts.map((p, i) => `${i ? 'L' : 'M'}${x(p[0]).toFixed(1)},${y(p[1]).toFixed(1)}`).join('')
  const mark = (v: number | undefined, cls: string) =>
    v === undefined ? null : <line x1={0} x2={W} y1={y(v)} y2={y(v)} className={cls} strokeDasharray="4 3" />
  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      className="ue:h-18 ue:w-full"
      preserveAspectRatio="none"
      role="img"
      aria-label={t('帧时间曲线')}
    >
      <path d={`${line}L${W},${H}L0,${H}Z`} className="ue:fill-accent/10" />
      <path d={line} className="ue:fill-none ue:stroke-accent" strokeWidth={1.2} vectorEffect="non-scaling-stroke" />
      {mark(hitch, 'ue:stroke-warning/70')}
      {mark(limit, 'ue:stroke-danger/70')}
    </svg>
  )
}

/** 曲线下面一行：p95、最大、卡顿（摘要里的数） */
export function PerfBrief({ perf }: { perf: Record<string, unknown> }) {
  const { cn } = h()
  const f = (perf.frame ?? {}) as Record<string, unknown>
  const n = (v: unknown) => (typeof v === 'number' ? String(v) : '–')
  return (
    <span className={cn('ue:font-mono ue:text-caption ue:text-subtle')}>
      {t('{f} 帧 · p95 {p} · 最大 {m} · 卡顿 {h}', {
        f: n(perf.frames),
        p: n(f.p95),
        m: n(f.max),
        h: n(perf.hitches),
      })}
      {typeof perf.excluded === 'number' && perf.excluded > 0 ? ' · ' + t('排除 {n} 帧', { n: perf.excluded }) : ''}
    </span>
  )
}
