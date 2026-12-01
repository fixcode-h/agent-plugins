import { CircleDot, ListChecks, Radio } from 'lucide-react'
import type { GtStep } from '../../../../shared/gt-script/index.ts'
import { h, t } from '../../../host.ts'
import { stepTitle } from '../gt-step-title.ts'
import { FieldForm } from '../gt-blocks/fields/FieldForm.tsx'
import type { FieldDef } from '../gt-blocks/fields/registry.ts'
import { Row } from '../gt-blocks/parts.tsx'
import { registerBlockUi, type InsertItem } from '../gt-blocks/registry.ts'
import { registerPayloadView, type PayloadViewProps } from '../gt-debug/payload-views.ts'
import { EventMatchFields, EventMatchList, listOf } from './events-match.tsx'
import { EventsWatchInspector } from './events-watch.tsx'

/**
 * 事件录像带（GameTest 2.15.0，设计稿 designs/GameTest提前监听事件-设计稿.md）：
 * 「开始录事件」在触发前挂上，「等事件」从录像带里找（等待开始前发生的也算），「事件断言」查发生过什么。
 * 只停留一两帧的状态（2 秒的开杯动画）用轮询的「等待」容易错过，用这三个
 */
const WATCH: FieldDef = {
  k: 'watch',
  label: () => t('录像带'),
  kind: 'mono',
  placeholder: () => 'clink',
  hint: () => t('前面「开始录事件」的录像带名'),
}

const WAIT_FIELDS: FieldDef[] = [
  WATCH,
  {
    k: 'consume',
    label: () => t('等到后移过去'),
    kind: 'tri',
    hint: () => t('默认是：下一次「等事件」从这条之后找，不再认它；只想看一眼选否'),
  },
  {
    k: 'saveAs',
    label: () => t('存成变量'),
    kind: 'mono',
    placeholder: () => 'opening',
    hint: () => t('存这条事件 {n, name, atMs, step, data}，后面用 $名字.data.字段'),
  },
]

const asObj = (v: unknown) =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined

/** 从哪看起：游标（默认）/ 整卷 / 从现在 / 某一步开始以后 */
function FromField({ step, onChange, def }: { step: GtStep; onChange: (s: GtStep) => void; def: string }) {
  const { ui } = h()
  const raw = typeof step.from === 'string' ? step.from : ''
  const mode = raw.startsWith('step:') ? 'step' : raw || def
  const set = (v: string) => {
    const out = { ...step }
    if (!v || v === def) delete out.from
    else out.from = v
    onChange(out)
  }
  return (
    <Row label={t('从哪看起')} hint={t('录像带里在这之前的事件不算')}>
      <div className="ue:flex ue:gap-1.5">
        <ui.Select
          size="sm"
          className="ue:min-w-0 ue:flex-1"
          value={mode}
          options={[
            { value: 'cursor', label: t('上次等到的之后') },
            { value: 'start', label: t('整卷（从开始录起）') },
            { value: 'now', label: t('从这一步开始') },
            { value: 'step', label: t('某一步开始以后') },
          ]}
          onChange={(e: { target: { value: string } }) => set(e.target.value === 'step' ? 'step:' : e.target.value)}
        />
        {mode === 'step' && (
          <ui.Input
            size="sm"
            className="ue:w-32 ue:font-mono"
            aria-label={t('步骤 id')}
            placeholder={t('步骤 id')}
            value={raw.slice(5)}
            onChange={(e: { target: { value: string } }) => set(`step:${e.target.value.trim()}`)}
          />
        )}
      </div>
    </Row>
  )
}

function EventsWaitInspector({ step, onChange }: { step: GtStep; onChange: (s: GtStep) => void }) {
  const { ui } = h()
  const isSeq = step.seq !== undefined
  const toMode = (seq: boolean) => {
    const { seq: _s, name: _n, match: _m, ...rest } = step
    onChange(seq ? { ...rest, seq: [] } : { ...rest, name: '' })
  }
  return (
    <div className="ue:flex ue:flex-col ue:gap-2.5">
      <FieldForm defs={WAIT_FIELDS} step={step} onChange={onChange} handled={['name', 'match', 'seq', 'from']} />
      <FromField step={step} onChange={onChange} def="cursor" />
      <Row label={t('等什么')}>
        <ui.Segmented
          size="sm"
          label={t('等什么')}
          value={isSeq ? 'seq' : 'one'}
          onChange={(v: string) => toMode(v === 'seq')}
          options={[
            { id: 'one', label: t('一件事') },
            { id: 'seq', label: t('按顺序几件') },
          ]}
        />
      </Row>
      {isSeq ? (
        <EventMatchList
          value={listOf(step.seq)}
          onChange={(v) => onChange({ ...step, seq: v })}
          addLabel={t('加一件')}
        />
      ) : (
        <EventMatchFields value={step} onChange={(v) => onChange(v as GtStep)} />
      )}
      <p className="ue:text-caption ue:text-subtle">
        {t('已经在录像带里的马上成功，不稳住；最多等多久是下面的总时限。')}
      </p>
    </div>
  )
}

const COUNT_OPS = () => [
  { value: 'equals', label: t('正好') },
  { value: 'gte', label: t('至少') },
  { value: 'lte', label: t('至多') },
]

/** 次数：{name, match, equals | gte | lte: N} */
function CountEditor({
  value,
  onChange,
}: {
  value: Record<string, unknown>
  onChange: (v: Record<string, unknown>) => void
}) {
  const { ui } = h()
  const op = COUNT_OPS().find((o) => value[o.value] !== undefined)?.value ?? 'equals'
  const n = value[op]
  return (
    <div className="ue:flex ue:flex-col ue:gap-1.5">
      <EventMatchFields value={value} onChange={onChange} />
      <Row label={t('发生了')}>
        <div className="ue:flex ue:items-center ue:gap-1.5">
          <ui.Select
            size="sm"
            className="ue:w-24"
            value={op}
            options={COUNT_OPS()}
            onChange={(e: { target: { value: string } }) => {
              const out = { ...value }
              for (const o of COUNT_OPS()) delete out[o.value]
              out[e.target.value] = typeof n === 'number' ? n : 1
              onChange(out)
            }}
          />
          <ui.Input
            size="sm"
            className="ue:w-20 ue:font-mono"
            inputMode="numeric"
            aria-label={t('次数')}
            value={n === undefined ? '' : String(n)}
            onChange={(e: { target: { value: string } }) => {
              const s = e.target.value.trim()
              const num = Number(s)
              onChange({ ...value, [op]: s && Number.isFinite(num) ? num : s })
            }}
          />
          <span className="ue:text-footnote ue:text-subtle">{t('次')}</span>
        </div>
      </Row>
    </div>
  )
}

/** 事件断言的一块：开关 + 内容（seq / none / count 至少写一个） */
function Part({
  label,
  on,
  onToggle,
  children,
}: {
  label: string
  on: boolean
  onToggle: (on: boolean) => void
  children: React.ReactNode
}) {
  return (
    <div className="ue:flex ue:flex-col ue:gap-1.5">
      <label className="ue:flex ue:cursor-pointer ue:items-center ue:gap-1.5 ue:text-footnote ue:text-fg">
        <input
          type="checkbox"
          className="ue:accent-(--accent)"
          checked={on}
          onChange={(e) => onToggle(e.target.checked)}
        />
        {label}
      </label>
      {on && <div className="ue:pl-5">{children}</div>}
    </div>
  )
}

function EventsExpectInspector({ step, onChange }: { step: GtStep; onChange: (s: GtStep) => void }) {
  const toggle = (k: string, make: () => unknown) => (on: boolean) => {
    const out = { ...step }
    if (on) out[k] = make()
    else delete out[k]
    onChange(out)
  }
  return (
    <div className="ue:flex ue:flex-col ue:gap-2.5">
      <FieldForm defs={[WATCH]} step={step} onChange={onChange} handled={['seq', 'none', 'count', 'from']} />
      <FromField step={step} onChange={onChange} def="start" />
      <Part label={t('按顺序发生过（中间可以夹别的）')} on={step.seq !== undefined} onToggle={toggle('seq', () => [])}>
        <EventMatchList
          value={listOf(step.seq)}
          onChange={(v) => onChange({ ...step, seq: v })}
          addLabel={t('加一件')}
        />
      </Part>
      <Part label={t('一条都没发生过')} on={step.none !== undefined} onToggle={toggle('none', () => [])}>
        <EventMatchList
          value={listOf(step.none)}
          onChange={(v) => onChange({ ...step, none: v })}
          addLabel={t('加一种')}
        />
      </Part>
      <Part
        label={t('发生的次数')}
        on={step.count !== undefined}
        onToggle={toggle('count', () => ({ name: '', equals: 1 }))}
      >
        <CountEditor value={asObj(step.count) ?? {}} onChange={(v) => onChange({ ...step, count: v })} />
      </Part>
      <p className="ue:text-caption ue:text-subtle">
        {t('不等待：查录像带里已经记下的，失败时列出实际发生的最近几条。')}
      </p>
    </div>
  )
}

//~ 回包的画法 ------------------------------------------------------------

/** 一条事件的小签：#3 phase · 1.20s */
function EventChip({ e, tone }: { e: Record<string, unknown>; tone?: 'danger' | 'warning' }) {
  const { cn } = h()
  const at = typeof e.atMs === 'number' ? `${(e.atMs / 1000).toFixed(2)}s` : ''
  return (
    <span
      className={cn(
        'ue:inline-flex ue:max-w-full ue:items-center ue:gap-1 ue:rounded-md ue:bg-hover ue:px-1.5 ue:py-px ue:font-mono ue:text-caption',
        tone === 'danger' ? 'ue:text-danger' : tone === 'warning' ? 'ue:text-warning' : 'ue:text-fg',
      )}
      title={e.data !== undefined ? JSON.stringify(e.data) : undefined}
    >
      <span className="ue:text-muted">#{String(e.n ?? '?')}</span>
      <span className="ue:truncate">{String(e.name ?? '')}</span>
      {at && <span className="ue:text-muted">{at}</span>}
    </span>
  )
}

/** 等到的那条（seq 是几条）+「比这一步开始早了多少」：早了说明不录像带就会错过 */
function MatchedView({ payload }: PayloadViewProps) {
  const list = Array.isArray(payload.matched) ? payload.matched : [payload.matched]
  const items = list.map(asObj).filter((x): x is Record<string, unknown> => !!x)
  if (!items.length) return null
  const early = typeof payload.earlyMs === 'number' ? payload.earlyMs : 0
  return (
    <div className="ue:flex ue:flex-wrap ue:items-center ue:gap-1.5">
      <span className="ue:text-caption ue:text-subtle">{t('等到')}</span>
      {items.map((e, i) => (
        <EventChip key={i} e={e} />
      ))}
      {early > 0 && (
        <span className="ue:text-caption ue:text-accent" title={t('这一步开始前就已经发生了：轮询的「等待」会错过它')}>
          {t('提前 {ms} 毫秒就发生了', { ms: Math.round(early) })}
        </span>
      )}
    </div>
  )
}

/** 对得上的那条在这次不看的那段里：被前面的「等事件」吃掉了，或「从哪看起」定晚了 */
function MissedBeforeView({ payload }: PayloadViewProps) {
  const e = asObj(payload.missedBefore)
  if (!e) return null
  return (
    <div className="ue:flex ue:flex-wrap ue:items-center ue:gap-1.5">
      <EventChip e={e} tone="warning" />
      <span className="ue:text-caption ue:text-warning">
        {t('其实发生过，但在 #{n} 之前：被前面的「等事件」用掉了，或「从哪看起」定晚了', { n: String(e.fromN ?? '?') })}
      </span>
    </div>
  )
}

function ViolatedView({ payload }: PayloadViewProps) {
  const e = asObj(payload.violated)
  if (!e) return null
  return (
    <div className="ue:flex ue:flex-wrap ue:items-center ue:gap-1.5">
      <span className="ue:text-caption ue:text-danger">{t('不该发生的发生了')}</span>
      <EventChip e={e} tone="danger" />
    </div>
  )
}

registerPayloadView({ key: 'matched', View: MatchedView })
registerPayloadView({ key: 'missedBefore', View: MissedBeforeView })
registerPayloadView({ key: 'violated', View: ViolatedView })

//~ 块和插入项 ------------------------------------------------------------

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
    action: 'events.watch',
    title: () => t('开始录事件'),
    icon: Radio,
    tone: 'run',
    summary: (s) => stepTitle(s),
    Inspector: EventsWatchInspector,
  },
  [
    item(
      'events.watch',
      () => t('开始录事件'),
      () => t('从这一步起录下委托、日志、值变化、Lua 调用，一闪而过的状态也不会错过'),
      () => ({ action: 'events.watch', as: 'evs', track: [{ name: 'state', value: '' }] }),
    ),
  ],
)
registerBlockUi(
  {
    action: 'events.wait',
    title: () => t('等事件'),
    icon: CircleDot,
    tone: 'run',
    summary: (s) => stepTitle(s),
    Inspector: EventsWaitInspector,
  },
  [
    item(
      'events.wait',
      () => t('等事件'),
      () => t('从录像带里找，等待开始前发生的也算'),
      () => ({ action: 'events.wait', watch: 'evs', name: 'state', match: "@e.data.to == ''" }),
    ),
  ],
)
registerBlockUi(
  {
    action: 'events.expect',
    title: () => t('事件断言'),
    icon: ListChecks,
    tone: 'run',
    summary: (s) => stepTitle(s),
    Inspector: EventsExpectInspector,
  },
  [
    item(
      'events.expect',
      () => t('事件断言'),
      () => t('录像带里按顺序发生过、没发生过、发生了几次'),
      () => ({ action: 'events.expect', watch: 'evs', seq: [] }),
    ),
  ],
)
