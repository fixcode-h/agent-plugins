import type { CondNode } from '../../../../../shared/gt-script/index.ts'
import { h, t } from '../../../../host.ts'
import { eventSummary, namesOf } from '../../gt-checks/events-summary.ts'
import { ExprInput } from '../ExprInput.tsx'
import type { CheckKind } from './registry.ts'

/**
 * 事件判断（GameTest 2.15.0）：{"event": 录像带名, "name": 事件名, "match": "@e.data.to == 'Opening'"}。
 * 录像带里有还没处理过的、对得上的事件就成立：守护的「事件来了」就是它，写在如果 / 等待里时只看不移游标。
 * 不 import gt-checks/events-match.tsx（它用条件编辑器，会和这张注册表绕成环），这里只认表达式写法
 */
function Editor({ value, onChange }: { value: CondNode; onChange: (c: CondNode) => void }) {
  const { ui } = h()
  const set = (k: string, v: unknown) => {
    const out = { ...value }
    if (v === undefined || v === '') delete out[k]
    else out[k] = v
    onChange(out)
  }
  const names = namesOf(value.name)
  return (
    <div className="ue:flex ue:flex-col ue:gap-1.5">
      <div className="ue:grid ue:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] ue:gap-1.5">
        <ui.Input
          size="sm"
          className="ue:font-mono"
          aria-label={t('录像带')}
          placeholder={t('录像带名')}
          value={String(value.event ?? '')}
          onChange={(e: { target: { value: string } }) => onChange({ ...value, event: e.target.value })}
        />
        <ui.Input
          size="sm"
          className="ue:font-mono"
          aria-label={t('事件名')}
          placeholder={t('事件名（不写 = 不限）')}
          defaultValue={names.join('、')}
          onChange={(e: { target: { value: string } }) => {
            const list = e.target.value
              .split(/[、,，]/)
              .map((x) => x.trim())
              .filter(Boolean)
            set('name', list.length > 1 ? list : list[0])
          }}
        />
      </div>
      {value.match === undefined || typeof value.match === 'string' ? (
        <ExprInput
          value={typeof value.match === 'string' ? value.match : ''}
          placeholder="@e.data.to == 'Opening'"
          onChange={(v) => set('match', v.trim() ? v : undefined)}
        />
      ) : (
        <p className="ue:text-caption ue:text-subtle">{t('数据条件写成了条件组，在 JSON 里改')}</p>
      )}
    </div>
  )
}

export const eventCheck: CheckKind = {
  id: 'event',
  label: () => t('事件来了'),
  hint: () => t('「开始录事件」的录像带里有还没处理过的这种事件'),
  badge: () => t('事件'),
  match: (c) => typeof c.event === 'string',
  make: () => ({ event: '', name: '' }),
  summary: (c) => t('{w} 来了 {e}', { w: String(c.event || '?'), e: eventSummary(c) }),
  Editor,
}
