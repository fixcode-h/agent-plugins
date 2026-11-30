import { Activity, Gauge, Plus, X } from 'lucide-react'
import { ChipGroup } from '@panel/web/src/components/ui/chip-group'
import type { GtStep } from '../../../../shared/gt-script/index.ts'
import { h, t } from '../../../host.ts'
import { stepTitle } from '../gt-step-title.ts'
import { useEditCtx } from '../gt-edit/ctx.ts'
import { FieldForm } from '../gt-blocks/fields/FieldForm.tsx'
import type { FieldDef } from '../gt-blocks/fields/registry.ts'
import { Row } from '../gt-blocks/parts.tsx'
import { registerBlockUi, type InsertItem } from '../gt-blocks/registry.ts'
import { registerPayloadView, type PayloadViewProps } from '../gt-debug/payload-views.ts'
import { PerfBrief, PerfCurve } from './perf-curve.tsx'
import { metricOf, PERF_METRICS, readMetric, STATS } from './perf-metrics.ts'

/**
 * 性能节点（GameTest 2.13.0 `perf.watch` / `perf.check`，设计稿 M3、效果图 4 右边）：
 * 「开始记性能」从这一步起按帧采样；「性能断言」按指标逐项设上限，旁边是上次的实际值，下面是上次的帧时间曲线
 */
const AS: FieldDef = {
  k: 'as',
  label: () => t('名字'),
  kind: 'mono',
  placeholder: () => 'main',
  hint: () => t('「开始记」和「断言」靠同一个名字对上，条件里读 @perf.名字.frame.p95'),
}

const WATCH_FIELDS: FieldDef[] = [
  AS,
  {
    k: 'hitchMs',
    label: () => t('卡顿门槛'),
    kind: 'number',
    unit: () => t('毫秒'),
    placeholder: () => '100',
    hint: () => t('一帧超过这么久记一次卡顿'),
  },
]
const CHECK_FIELDS: FieldDef[] = [
  AS,
  {
    k: 'minFrames',
    label: () => t('至少几帧'),
    kind: 'number',
    placeholder: () => '10',
    hint: () => t('采到的帧比这少就判不了，算失败'),
  },
]

const asObj = (v: unknown) =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined

function useLast(step: GtStep, action: string) {
  const ctx = useEditCtx()
  const id = typeof step.id === 'string' ? step.id : undefined
  const last = id ? ctx.lastResult?.(id) : undefined
  return { ctx, last: last?.action === action ? last : undefined }
}

function PerfWatchInspector({ step, onChange }: { step: GtStep; onChange: (s: GtStep) => void }) {
  const stats = Array.isArray(step.stats) ? step.stats.map(String) : []
  return (
    <div className="ue:flex ue:flex-col ue:gap-2.5">
      <FieldForm defs={WATCH_FIELDS} step={step} onChange={onChange} handled={['stats']} />
      <Row label={t('记哪些')}>
        <ChipGroup
          multiple
          size="sm"
          label={t('记哪些')}
          options={STATS()}
          // 不写 = 全记：界面上显示成全选，全选了就不写
          value={stats.length ? stats : STATS().map((s) => s.id)}
          onChange={(v: string[]) => {
            const next = { ...step }
            if (!v.length || v.length === STATS().length) delete next.stats
            else next.stats = v
            onChange(next)
          }}
        />
      </Row>
      <p className="ue:text-caption ue:text-subtle">
        {t('断点、调试暂停的帧不算。测长稳时把它放在循环外面，「性能断言」放在循环后面。')}
      </p>
    </div>
  )
}

/** 指标表的一行：指标、≤ 上限、上次的值（超了上限标红） */
function LimitRow({
  metric,
  value,
  last,
  onMetric,
  onValue,
  onRemove,
}: {
  metric: string
  value: unknown
  last?: number
  onMetric: (m: string) => void
  onValue: (v: number | undefined) => void
  onRemove: () => void
}) {
  const { ui, cn } = h()
  const m = metricOf(metric)
  const over = last !== undefined && typeof value === 'number' && last > value
  return (
    <div className="ue:grid ue:grid-cols-[minmax(0,1fr)_auto_64px_56px_auto] ue:items-center ue:gap-1.5">
      <ui.Select
        size="sm"
        className="ue:w-full"
        value={metric}
        options={[
          ...PERF_METRICS.map((x) => ({ value: x.id, label: x.label() })),
          ...(m ? [] : [{ value: metric, label: metric }]),
        ]}
        onChange={(e: { target: { value: string } }) => onMetric(e.target.value)}
      />
      <span className="ue:text-footnote ue:text-subtle">≤</span>
      <ui.Input
        size="sm"
        className="ue:w-full ue:font-mono"
        inputMode="decimal"
        aria-label={t('上限')}
        defaultValue={typeof value === 'number' ? String(value) : ''}
        onChange={(e: { target: { value: string } }) => {
          const s = e.target.value.trim()
          const n = Number(s)
          if (!s) onValue(undefined)
          else if (Number.isFinite(n)) onValue(n)
        }}
      />
      <span
        className={cn('ue:truncate ue:font-mono ue:text-caption', over ? 'ue:text-danger' : 'ue:text-success')}
        title={t('上次的实际值')}
      >
        {last === undefined ? '' : `${last} ${m?.unit() ?? ''}`}
      </span>
      <ui.IconButton icon={X} size="sm" label={t('去掉这个指标')} onClick={onRemove} />
    </div>
  )
}

function PerfCheckInspector({ step, onChange }: { step: GtStep; onChange: (s: GtStep) => void }) {
  const { ui } = h()
  const { ctx, last } = useLast(step, 'perf.check')
  const limits = asObj(step.limits) ?? {}
  const perf = asObj(last?.payload?.perf)
  const setLimits = (next: Record<string, unknown>) => onChange({ ...step, limits: next })
  const keys = Object.keys(limits)
  const unused = PERF_METRICS.find((m) => !(m.id in limits))
  return (
    <div className="ue:flex ue:flex-col ue:gap-2.5">
      <FieldForm defs={CHECK_FIELDS} step={step} onChange={onChange} handled={['limits']} />
      <div className="ue:flex ue:flex-col ue:gap-1.5">
        <span className="ue:text-footnote ue:text-subtle">{t('上限（实际 ≤ 上限才算过）')}</span>
        {keys.map((k) => (
          <LimitRow
            key={k}
            metric={k}
            value={limits[k]}
            last={perf ? readMetric(perf, k) : undefined}
            onMetric={(m) =>
              setLimits(Object.fromEntries(keys.map((x) => (x === k ? [m, limits[k]] : [x, limits[x]]))))
            }
            onValue={(v) => setLimits({ ...limits, [k]: v ?? 0 })}
            onRemove={() => setLimits(Object.fromEntries(keys.filter((x) => x !== k).map((x) => [x, limits[x]])))}
          />
        ))}
        {unused && (
          <div>
            <ui.Button
              size="sm"
              variant="secondary"
              onClick={() => setLimits({ ...limits, [unused.id]: unused.suggest })}
            >
              <Plus className="ue:h-3.5 ue:w-3.5" />
              {t('加指标')}
            </ui.Button>
          </div>
        )}
      </div>
      {perf ? (
        <div className="ue:flex ue:flex-col ue:gap-1 ue:pt-1">
          <span className="ue:text-caption ue:text-subtle">{t('上次帧时间（ms）· 断点和调试暂停的帧已排除')}</span>
          {typeof last?.payload?.curve === 'string' && (
            <PerfCurve
              project={ctx.project}
              file={last.payload.curve}
              limit={typeof limits['frame.max'] === 'number' ? (limits['frame.max'] as number) : undefined}
            />
          )}
          <PerfBrief perf={perf} />
        </div>
      ) : (
        <p className="ue:text-caption ue:text-subtle">
          {t('前面要有同名的「开始记性能」。跑过一次后这里显示每个指标上次的值和帧时间曲线。')}
        </p>
      )}
    </div>
  )
}

/** 报告行：每个指标「实际 / 上限」小签，超了的标红 */
function PerfCheckView({ payload }: PayloadViewProps) {
  const { cn } = h()
  const checks = Array.isArray(payload.checks) ? (payload.checks as Record<string, unknown>[]) : []
  if (!checks.length) return null
  return (
    <div className="ue:flex ue:flex-wrap ue:gap-1.5">
      {checks.map((c) => (
        <span
          key={String(c.metric)}
          className={cn(
            'ue:inline-flex ue:items-center ue:gap-1 ue:rounded-md ue:bg-hover ue:px-1.5 ue:py-px ue:font-mono ue:text-caption',
            c.ok ? 'ue:text-fg' : 'ue:text-danger',
          )}
        >
          <span className="ue:text-muted">{metricOf(String(c.metric))?.label() ?? String(c.metric)}</span>
          {String(c.actual ?? '–')} {c.ok ? '≤' : '>'} {String(c.limit)}
        </span>
      ))}
    </div>
  )
}

registerPayloadView({ key: 'checks', View: PerfCheckView })

const item = (id: string, label: () => string, hint: () => string, make: () => GtStep): InsertItem => ({
  id: `check-${id}`,
  group: () => t('检查'),
  label,
  hint,
  slash: id,
  action: id,
  make,
})

registerBlockUi(
  {
    action: 'perf.watch',
    title: () => t('开始记性能'),
    icon: Activity,
    tone: 'run',
    summary: (s) => stepTitle(s),
    Inspector: PerfWatchInspector,
  },
  [
    item(
      'perf.watch',
      () => t('开始记性能'),
      () => t('从这一步起记帧时间、卡顿、内存'),
      () => ({ action: 'perf.watch', as: 'main' }),
    ),
  ],
)
registerBlockUi(
  {
    action: 'perf.check',
    title: () => t('性能断言'),
    icon: Gauge,
    tone: 'run',
    summary: (s) => stepTitle(s),
    Inspector: PerfCheckInspector,
  },
  [
    item(
      'perf.check',
      () => t('性能断言'),
      () => t('帧时间、卡顿、内存超过上限就失败'),
      () => ({
        action: 'perf.check',
        as: 'main',
        limits: { 'frame.p95': 33, hitches: 0 },
      }),
    ),
  ],
)
