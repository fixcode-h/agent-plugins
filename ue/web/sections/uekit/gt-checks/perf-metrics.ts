import { t } from '../../../host.ts'

/**
 * perf.check 的指标（GameTest 2.13.0，和 C++ GameTestPerfWatch::MetricNames 一一对应）：
 * 名字给人看，单位跟着显示；默认上限是新加一行时填的建议值
 */
export interface PerfMetric {
  id: string
  label: () => string
  unit: () => string
  suggest: number
}

const ms = () => 'ms'
const mb = () => 'MB'
const times = () => t('次')

export const PERF_METRICS: PerfMetric[] = [
  { id: 'frame.p95', label: () => t('帧时间 p95'), unit: ms, suggest: 33 },
  { id: 'frame.p50', label: () => t('帧时间 p50'), unit: ms, suggest: 20 },
  { id: 'frame.p99', label: () => t('帧时间 p99'), unit: ms, suggest: 50 },
  { id: 'frame.max', label: () => t('帧时间最大'), unit: ms, suggest: 100 },
  { id: 'frame.avg', label: () => t('帧时间平均'), unit: ms, suggest: 20 },
  { id: 'hitches', label: () => t('卡顿次数'), unit: times, suggest: 0 },
  { id: 'game.p95', label: () => t('游戏线程 p95'), unit: ms, suggest: 25 },
  { id: 'game.max', label: () => t('游戏线程最大'), unit: ms, suggest: 60 },
  { id: 'game.avg', label: () => t('游戏线程平均'), unit: ms, suggest: 15 },
  { id: 'render.p95', label: () => t('渲染线程 p95'), unit: ms, suggest: 25 },
  { id: 'render.max', label: () => t('渲染线程最大'), unit: ms, suggest: 60 },
  { id: 'render.avg', label: () => t('渲染线程平均'), unit: ms, suggest: 15 },
  { id: 'mem.deltaMB', label: () => t('内存增量'), unit: mb, suggest: 50 },
  { id: 'mem.peakMB', label: () => t('内存峰值'), unit: mb, suggest: 4096 },
  { id: 'mem.nowMB', label: () => t('内存现在'), unit: mb, suggest: 4096 },
]

export const metricOf = (id: string) => PERF_METRICS.find((m) => m.id === id)

/** 摘要（@perf.<名字> / payload.perf）里按指标名取数：frame.p95 → perf.frame.p95，hitches 在顶层 */
export function readMetric(summary: unknown, id: string): number | undefined {
  let cur: unknown = summary
  for (const k of id.split('.')) {
    if (!cur || typeof cur !== 'object') return undefined
    cur = (cur as Record<string, unknown>)[k]
  }
  return typeof cur === 'number' ? cur : undefined
}

export const STATS = () => [
  { id: 'frame', label: t('帧时间') },
  { id: 'game', label: t('游戏线程') },
  { id: 'render', label: t('渲染线程') },
  { id: 'mem', label: t('内存') },
]
