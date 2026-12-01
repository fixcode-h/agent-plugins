import { Plus, X } from 'lucide-react'
import { h, t } from '../../../host.ts'
import { CondEditor } from '../gt-cond/CondEditor.tsx'
import { ExprInput } from '../gt-cond/ExprInput.tsx'
import { Row } from '../gt-blocks/parts.tsx'
import { namesOf } from './events-summary.ts'

/**
 * 「要找的一种事件」（GameTest 2.15.0 的 FGameTestEventMatcher）：`"Ready"` 或 `{name, match}`。
 * events.wait 的 name / match、seq / none 的每一项、count、条件里的事件判断、守护 on 都是这个形状，编辑器只写这一份
 */
export type EventItem = string | { name?: string | string[]; match?: unknown; [k: string]: unknown }

const asObj = (v: unknown) =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined

const writeNames = (list: string[]) => (list.length === 0 ? undefined : list.length === 1 ? list[0] : list)

/**
 * 名字 + 条件两行。value 是带 name / match 的对象（步骤本身、事件判断、seq 的一项都行），只改这两个键，别的原样带回
 */
export function EventMatchFields({
  value,
  onChange,
}: {
  value: Record<string, unknown>
  onChange: (v: Record<string, unknown>) => void
}) {
  const { ui } = h()
  const set = (k: string, v: unknown) => {
    const out = { ...value }
    if (v === undefined || v === '') delete out[k]
    else out[k] = v
    onChange(out)
  }
  const m = value.match
  return (
    <>
      <Row label={t('事件名')} hint={t('几个名字用顿号隔开，任一对上就算；不写 = 名字不限')}>
        <ui.Input
          size="sm"
          className="ue:w-full ue:font-mono"
          placeholder={t('例如 phase、OnRaise')}
          defaultValue={namesOf(value.name).join('、')}
          onChange={(e: { target: { value: string } }) =>
            set(
              'name',
              writeNames(
                e.target.value
                  .split(/[、,，]/)
                  .map((x) => x.trim())
                  .filter(Boolean),
              ),
            )
          }
        />
      </Row>
      <Row label={t('数据满足')} hint={t('@e 是正在比的那条事件：@e.data.字段、@e.name、@e.step、@e.atMs')}>
        {m === undefined || typeof m === 'string' ? (
          <ExprInput
            value={typeof m === 'string' ? m : ''}
            placeholder="@e.data.to == 'Opening'"
            onChange={(v) => set('match', v.trim() ? v : undefined)}
          />
        ) : (
          // 写成条件组的（Agent 写的 {all: [...]}）照条件组改，不强行转成表达式
          <CondEditor compact value={m} onChange={(c) => set('match', c)} />
        )}
      </Row>
    </>
  )
}

/** seq / none 的列表：每项一张小卡片，字符串（只写了名字）打开时按对象改 */
export function EventMatchList({
  value,
  onChange,
  addLabel,
}: {
  value: EventItem[]
  onChange: (v: EventItem[]) => void
  addLabel: string
}) {
  const { ui } = h()
  const norm = (x: EventItem): Record<string, unknown> => (typeof x === 'string' ? { name: x } : { ...x })
  // 只写了名字的存回字符串（和 Agent 写的、文档里的样子一致）
  const back = (o: Record<string, unknown>): EventItem =>
    Object.keys(o).length === 1 && typeof o.name === 'string' ? o.name : o
  return (
    <div className="ue:flex ue:flex-col ue:gap-1.5">
      {value.map((x, i) => (
        <div
          key={i}
          className="ue:flex ue:items-start ue:gap-1.5 ue:rounded-(--c-row-radius) ue:border ue:border-line ue:p-2"
        >
          <span className="ue:w-4 ue:shrink-0 ue:pt-1.5 ue:font-mono ue:text-caption ue:text-subtle">{i + 1}</span>
          <div className="ue:flex ue:min-w-0 ue:flex-1 ue:flex-col ue:gap-1.5">
            <EventMatchFields
              value={norm(x)}
              onChange={(o) => onChange(value.map((y, j) => (j === i ? back(o) : y)))}
            />
          </div>
          <ui.IconButton
            icon={X}
            size="sm"
            label={t('去掉这一项')}
            onClick={() => onChange(value.filter((_, j) => j !== i))}
          />
        </div>
      ))}
      <div>
        <ui.Button size="sm" variant="secondary" onClick={() => onChange([...value, ''])}>
          <Plus className="ue:h-3.5 ue:w-3.5" />
          {addLabel}
        </ui.Button>
      </div>
    </div>
  )
}

/** seq / none 读成列表：字符串也当只有一项 */
export const listOf = (v: unknown): EventItem[] =>
  Array.isArray(v) ? (v as EventItem[]) : typeof v === 'string' || asObj(v) ? [v as EventItem] : []
