import { Plus, X } from 'lucide-react'
import type { ReactNode } from 'react'
import type { GtStep } from '../../../../shared/gt-script/index.ts'
import { h, t } from '../../../host.ts'
import { FieldForm } from '../gt-blocks/fields/FieldForm.tsx'
import type { FieldDef } from '../gt-blocks/fields/registry.ts'

/**
 * 「开始录事件」（GameTest 2.15.0 `events.watch`）的检查器：录像带名、留几条、契约，
 * 下面按来源分四块（对象上的委托、日志行、值变化、Lua 函数调用），可以混写，记到同一卷里
 */
export const WATCH_FIELDS: FieldDef[] = [
  {
    k: 'as',
    label: () => t('录像带名'),
    kind: 'mono',
    placeholder: () => 'clink',
    hint: () => t('后面的「等事件」「事件断言」、守护的「事件来了」按这个名字找'),
  },
  {
    k: 'keep',
    label: () => t('最多留'),
    kind: 'number',
    unit: () => t('条'),
    placeholder: () => '500',
    hint: () => t('超过就挤掉最早的（上限 5000），报告里记挤掉了几条'),
  },
  {
    k: 'contract',
    label: () => t('事件契约'),
    kind: 'mono',
    placeholder: () => 'Clink',
    hint: () => t('场景根 _events.json 里的名字：写了以后检查事件名和 @e.data 的字段，等契约里没有的事件直接报错'),
  },
  {
    k: 'obj',
    label: () => t('对象'),
    kind: 'obj',
    hint: () => t('要听委托的对象（子系统、Actor、控件），和下面的「委托」一起写'),
  },
  {
    k: 'events',
    label: () => t('委托'),
    kind: 'words',
    placeholder: () => 'OnQuestFinished',
    hint: () => t('对象上的动态多播委托（蓝图事件分发器）名字，参数记进 data'),
  },
  {
    k: 'luaFn',
    label: () => t('Lua 函数'),
    kind: 'words',
    placeholder: () => 'Game.Clink.ClinkMgr:OnRaise',
    hint: () => t('每被调一次记一条，参数记进 data.args；「模块:方法」冒号调、「模块.函数」点调。不改游戏的 Lua 文件'),
  },
]

const asObj = (v: unknown) =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined

/** 一块来源：标题 + 一行说明 + 列表 + 「加一条」 */
function Source({
  title,
  hint,
  children,
  onAdd,
  addLabel,
}: {
  title: string
  hint: string
  children: ReactNode
  onAdd: () => void
  addLabel: string
}) {
  const { ui } = h()
  return (
    <div className="ue:flex ue:flex-col ue:gap-1.5">
      <span className="ue:text-footnote ue:text-subtle" title={hint}>
        {title}
      </span>
      {children}
      <div>
        <ui.Button size="sm" variant="secondary" onClick={onAdd}>
          <Plus className="ue:h-3.5 ue:w-3.5" />
          {addLabel}
        </ui.Button>
      </div>
    </div>
  )
}

/** 列表的一行：几个输入框 + 去掉 */
function ItemRow({ cols, children, onRemove }: { cols: string; children: ReactNode; onRemove: () => void }) {
  const { ui } = h()
  return (
    <div className={`ue:grid ue:items-center ue:gap-1.5 ${cols}`}>
      {children}
      <ui.IconButton icon={X} size="sm" label={t('去掉这一条')} onClick={onRemove} />
    </div>
  )
}

function TextIn({
  value,
  onChange,
  placeholder,
  label,
  mono,
}: {
  value: unknown
  onChange: (v: string) => void
  placeholder?: string
  label: string
  mono?: boolean
}) {
  const { ui, cn } = h()
  return (
    <ui.Input
      size="sm"
      className={cn('ue:w-full', mono && 'ue:font-mono')}
      aria-label={label}
      placeholder={placeholder}
      value={typeof value === 'string' ? value : value === undefined ? '' : String(value)}
      onChange={(e: { target: { value: string } }) => onChange(e.target.value)}
    />
  )
}

/** 改列表里第 i 项的一个键；空值去掉这个键（list 已经是对象，字符串写法由调用方先转好） */
function setAt(list: Record<string, unknown>[], i: number, k: string, v: unknown): Record<string, unknown>[] {
  return list.map((o, j) => {
    if (j !== i) return o
    const out = { ...o }
    if (v === undefined || v === '') delete out[k]
    else out[k] = v
    return out
  })
}

function LogRows({ step, onChange }: { step: GtStep; onChange: (s: GtStep) => void }) {
  const { ui } = h()
  // 旧写法 log: "文字"（2.14 以前只认一段文字）也当一条
  const raw: unknown[] = Array.isArray(step.log) ? step.log : step.log !== undefined ? [step.log] : []
  const list = raw.map((x) => asObj(x) ?? { has: String(x) })
  const put = (next: Record<string, unknown>[]) => {
    const out = { ...step }
    if (next.length) out.log = next
    else delete out.log
    onChange(out)
  }
  return (
    <Source
      title={t('日志行')}
      hint={t('日志行包含这段文字（不分大小写）就记一条；「拆字段」把行里的 键=值 拆进 data，原文在 data.$line')}
      addLabel={t('加日志')}
      onAdd={() => put([...list, { has: '', name: '' }])}
    >
      {list.map((o, i) => {
        return (
          <ItemRow
            key={i}
            cols="ue:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_88px_auto]"
            onRemove={() => put(list.filter((_, j) => j !== i))}
          >
            <TextIn
              label={t('包含')}
              placeholder={t('包含的文字')}
              value={o.has}
              onChange={(v) => put(setAt(list, i, 'has', v))}
            />
            <TextIn
              label={t('记成')}
              mono
              placeholder={t('事件名')}
              value={o.name}
              onChange={(v) => put(setAt(list, i, 'name', v))}
            />
            <ui.Select
              size="sm"
              className="ue:w-full"
              value={typeof o.fields === 'string' ? o.fields : ''}
              options={[
                { value: '', label: t('不拆') },
                { value: 'kv', label: t('键=值') },
                { value: 'regex', label: t('正则') },
              ]}
              onChange={(e: { target: { value: string } }) => put(setAt(list, i, 'fields', e.target.value))}
            />
          </ItemRow>
        )
      })}
      {list.some((o) => o.fields === 'regex') && (
        <p className="ue:text-caption ue:text-subtle">
          {t('正则的 regex 和 names（捕获组的名字）在「高级」的 JSON 里写')}
        </p>
      )}
    </Source>
  )
}

function TrackRows({ step, onChange }: { step: GtStep; onChange: (s: GtStep) => void }) {
  // 只写了表达式的（"@luaMod.X.State"）当成 {value}
  const raw: unknown[] = Array.isArray(step.track) ? step.track : step.track !== undefined ? [step.track] : []
  const list = raw.map((x) => asObj(x) ?? { value: String(x) })
  const put = (next: Record<string, unknown>[]) => {
    const out = { ...step }
    if (next.length) out.track = next
    else delete out.track
    onChange(out)
  }
  return (
    <Source
      title={t('值变化')}
      hint={t('每帧读一次这个值，变了记一条 {from, to}；挂上时先记一条当前值。只停留一两帧的状态也记得到')}
      addLabel={t('加一个值')}
      onAdd={() => put([...list, { name: '', value: '' }])}
    >
      {list.map((o, i) => {
        return (
          <ItemRow
            key={i}
            cols="ue:grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)_72px_auto]"
            onRemove={() => put(list.filter((_, j) => j !== i))}
          >
            <TextIn
              label={t('记成')}
              mono
              placeholder={t('事件名')}
              value={o.name}
              onChange={(v) => put(setAt(list, i, 'name', v))}
            />
            <TextIn
              label={t('值')}
              mono
              placeholder="@luaMod.Game.Clink.Phase"
              value={o.value}
              onChange={(v) => put(setAt(list, i, 'value', v))}
            />
            <TextIn
              label={t('间隔毫秒')}
              mono
              placeholder={t('每帧')}
              value={o.everyMs}
              onChange={(v) =>
                put(setAt(list, i, 'everyMs', v.trim() && Number.isFinite(Number(v)) ? Number(v) : undefined))
              }
            />
          </ItemRow>
        )
      })}
    </Source>
  )
}

export function EventsWatchInspector({ step, onChange }: { step: GtStep; onChange: (s: GtStep) => void }) {
  return (
    <div className="ue:flex ue:flex-col ue:gap-3">
      <FieldForm defs={WATCH_FIELDS} step={step} onChange={onChange} handled={['log', 'track']} />
      <TrackRows step={step} onChange={onChange} />
      <LogRows step={step} onChange={onChange} />
      <p className="ue:text-caption ue:text-subtle">
        {t('放在触发它的那一步前面：从这一步起一直录到运行结束，录下的整卷存进 events/<录像带名>.jsonl，报告里能看。')}
      </p>
    </div>
  )
}
