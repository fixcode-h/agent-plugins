import { Activity, Cpu, FileText, FlaskConical, Save } from 'lucide-react'
import type { Instance } from '../../../server/types.ts'
import type { Badges } from '../../ctx.tsx'
import { h, t } from '../../host.ts'
import { Confirm, fmtTime, kindLabel } from '../../ui.tsx'
import type { GtRunSummary } from '../uekit/gt-run/types.ts'
import { Readout } from './parts.tsx'

/** 读数的种类：概览页四个（进程、没保存、日志、帧时间），对话右栏换掉进程（实例卡上已有）、加最近一次测试 */
export type ReadoutId = 'procs' | 'dirty' | 'logs' | 'frame' | 'tests'

/**
 * 一排读数（概览页顶上、对话右栏「读数」块共用）：数据都来自徽标请求（badges?overview=1）和 gt.runs，不另取。
 * compact 时窄栏里两列排、说明行省掉
 */
export function Readouts({
  show,
  live,
  badges,
  lastRun,
  go,
  compact,
}: {
  show: ReadoutId[]
  live: Instance[]
  badges?: Badges
  lastRun?: GtRunSummary
  go: (section: string, sub?: string) => void
  compact?: boolean
}) {
  const { cn } = h()
  const errors = badges?.errors
  const frame = badges?.overview?.frame
  const pie = live.flatMap((i) => i.worlds).filter((w) => w.type === 'PIE').length
  const kinds = [...new Set(live.map((i) => kindLabel(i.kind)))]
  const cells: Record<ReadoutId, () => React.ReactNode> = {
    procs: () => (
      <Readout
        key="procs"
        compact={compact}
        icon={Cpu}
        title={t('运行中的进程')}
        value={live.length}
        unit={live.length ? kinds.join(' · ') : t('UE 没在运行')}
        desc={pie ? t('PIE 世界 {n} 个', { n: pie }) : undefined}
      />
    ),
    dirty: () => (
      <Readout
        key="dirty"
        compact={compact}
        icon={Save}
        title={t('改了没保存')}
        value={badges?.dirty ?? 0}
        unit={t('个资源')}
        tone={badges?.dirty ? 'warn' : 'muted'}
        onClick={() => go('assets')}
      />
    ),
    logs: () => (
      <Readout
        key="logs"
        compact={compact}
        icon={FileText}
        title={t('本次日志')}
        value={errors ?? '—'}
        unit={errors !== undefined ? t('个错误 · {w} 个警告', { w: badges?.warnings ?? 0 }) : undefined}
        desc={live.length ? undefined : t('UE 没在运行，点这里看上次的日志')}
        tone={errors ? 'danger' : 'muted'}
        onClick={() => go('logs', errors ? 'error' : '')}
      />
    ),
    frame: () => (
      <Readout
        key="frame"
        compact={compact}
        icon={Activity}
        title={t('帧时间')}
        value={frame ? frame.frame.toFixed(1) : '—'}
        unit={
          frame
            ? compact
              ? `ms · GPU ${frame.gpu.toFixed(1)}`
              : `ms · Game ${frame.game.toFixed(1)} · GPU ${frame.gpu.toFixed(1)}`
            : undefined
        }
        desc={frame ? undefined : live.length ? t('取样中…') : t('UE 没在运行')}
        tone={frame && frame.frame > 33.4 ? 'warn' : 'muted'}
        onClick={() => go('perf')}
      />
    ),
    tests: () => (
      <Readout
        key="tests"
        compact={compact}
        icon={FlaskConical}
        title={t('最近一次测试')}
        value={lastRun ? (lastRun.succeeded ? lastRun.total : lastRun.failed) : '—'}
        unit={
          lastRun
            ? lastRun.succeeded
              ? t('项全过 · {name}', { name: lastRun.name })
              : t('/ {n} 失败 · {name}', { n: lastRun.total, name: lastRun.name })
            : t('还没跑过')
        }
        desc={lastRun?.startedAtUtc ? fmtTime(lastRun.startedAtUtc) : undefined}
        tone={!lastRun ? 'muted' : lastRun.succeeded ? 'muted' : 'danger'}
        onClick={() => go('gametest')}
      />
    ),
  }
  return (
    <div
      className={cn(
        'ue:grid ue:gap-px ue:bg-line',
        compact
          ? 'ue:shrink-0 ue:grid-cols-2 ue:overflow-hidden ue:rounded-lg ue:border ue:border-line'
          : 'ue:sm:grid-cols-2 ue:xl:grid-cols-4',
      )}
    >
      {show.map((id) => cells[id]())}
    </div>
  )
}

/** 「全部撤回」的确认（概览页、对话右栏共用） */
export function UndoAllConfirm({
  open,
  count,
  onOk,
  onCancel,
}: {
  open: boolean
  count: number
  onOk: () => void
  onCancel: () => void
}) {
  return (
    <Confirm open={open} title={t('全部撤回')} okText={t('全部撤回')} danger onOk={onOk} onCancel={onCancel}>
      {t('把还在生效的 {n} 处运行时修改按从新到旧撤回到改之前的值。资源的修改不在这里，用「资源」页的「放弃改动」。', {
        n: count,
      })}
    </Confirm>
  )
}
