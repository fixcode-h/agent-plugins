import { t } from '@shared/i18n'
import { WIDGETS, type Widget } from '@shared/umg'
import {
  BIND_PROP,
  DATA_FIELD_PROP,
  DATA_SET_PROP,
  bindMap,
  findDataSet,
  type DataType,
  type DesignData,
} from '@shared/design-data'
import { bindTargets } from '@shared/data/binding'
import { Select } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import { Database } from 'lucide-react'
import { FieldRow } from './fields'

/**
 * 属性面板的「数据」分组（用户 2026-12-03 要标题、头像、换图的控件都能填数据）：
 * 按绑定注册表列出这个控件能跟着数据变的属性，每行选一个字段；容器还能选「读哪条单条数据」，
 * 列表控件选「按哪张表出条目」。改的是控件的 Bind / DataSet，只影响画板预览，导出时剔除
 */
export function DataBindSection({
  widget,
  data,
  onChange,
  onOpenData,
}: {
  widget: Widget
  data: DesignData | undefined
  onChange: (w: Widget, key: string) => void
  /** 到数据页打开这个集合（「用在」双向跳转的另一头）；空字符串是只切到数据页 */
  onOpenData?: (setId: string) => void
}) {
  const targets = bindTargets(widget.Type)
  const def = WIDGETS[widget.Type]
  const sets = data?.sets ?? []
  const lists = sets.filter((s) => s.kind !== 'record')
  const records = sets.filter((s) => s.kind === 'record')
  // 所有字段按 key 去重：同名字段在不同集合里，渲染时由近到远取，面板只需要选 key
  const fields = new Map<string, { type: DataType; from: string[] }>()
  for (const s of sets)
    for (const f of s.fields) {
      const cur = fields.get(f.key)
      if (cur) cur.from.push(s.label || s.name)
      else fields.set(f.key, { type: f.type, from: [s.label || s.name] })
    }
  const bind = bindMap(widget) ?? {}
  const legacy = String(widget.Properties?.[DATA_FIELD_PROP] ?? '')
  const setProps = (patch: Record<string, unknown>, key: string) => {
    const props = { ...widget.Properties }
    for (const [k, v] of Object.entries(patch)) {
      if (v === undefined || v === '' || (typeof v === 'object' && v && !Object.keys(v).length)) delete props[k]
      else props[k] = v
    }
    onChange({ ...widget, Properties: props }, key)
  }
  const setBind = (prop: string, key: string) => {
    const next = { ...bind }
    if (key) next[prop] = key
    else delete next[prop]
    // 旧写法 DataField 绑的是第一个属性：在这里改它时换成 Bind，两处不会打架
    const patch: Record<string, unknown> = { [BIND_PROP]: next }
    if (legacy && prop === targets[0]?.prop) patch[DATA_FIELD_PROP] = ''
    setProps(patch, `bind:${widget.id}:${prop}`)
  }
  const boundSet = String(widget.Properties?.[DATA_SET_PROP] ?? '')
  // 跳到数据页时打开哪个集合：绑着的表 / 单条优先，其次是第一个绑着的字段所在的集合
  const firstKey = Object.values(bind)[0] ?? legacy
  const openTarget =
    findDataSet(data, boundSet)?.id ?? sets.find((s) => s.fields.some((f) => f.key === firstKey))?.id ?? ''
  const pick = def?.entries ? lists : def?.children !== 'none' ? records : []
  if (!targets.length && !pick.length) return null
  return (
    <>
      {pick.length > 0 && (
        <FieldRow
          label={def?.entries ? t('按哪张表出条目') : t('读哪条单条数据')}
          title={
            def?.entries
              ? t('每行出一个条目，条目里的控件读这一行')
              : t('这个容器里的控件优先读这条单条数据（不选时读所有单条数据）')
          }
        >
          <Select
            size="xs"
            className="ud:min-w-0 ud:flex-1"
            aria-label={def?.entries ? t('按哪张表出条目') : t('读哪条单条数据')}
            value={findDataSet(data, boundSet)?.id ?? ''}
            onChange={(e) => setProps({ [DATA_SET_PROP]: e.target.value }, `bindset:${widget.id}`)}
            options={[
              { value: '', label: t('（不绑）') },
              ...pick.map((s) => ({ value: s.id, label: s.label || s.name })),
            ]}
          />
        </FieldRow>
      )}
      {targets.map((b, i) => {
        const cur = bind[b.prop] ?? (i === 0 ? legacy : '')
        const options = [...fields].filter(([, f]) => b.types.includes(f.type))
        return (
          <FieldRow key={b.prop} label={b.label()} title={b.prop}>
            <Select
              size="xs"
              className="ud:min-w-0 ud:flex-1"
              aria-label={t('{prop} 跟哪个字段', { prop: b.label() })}
              value={cur}
              onChange={(e) => setBind(b.prop, e.target.value)}
              options={[
                { value: '', label: t('（不绑）') },
                ...options.map(([key, f]) => ({ value: key, label: key, short: `${key} · ${f.from.join('、')}` })),
                // 绑着的字段已经不在数据里：留着显示，免得看起来像没绑
                ...(cur && !fields.has(cur) ? [{ value: cur, label: t('{key}（不存在）', { key: cur }) }] : []),
              ]}
            />
          </FieldRow>
        )
      })}
      {!fields.size && (
        <p className="ud:px-3 ud:py-1 ud:text-caption ud:text-subtle">
          {t('还没有数据字段：在「数据」页新建单条数据或表，再回来选')}
        </p>
      )}
      {onOpenData && (
        <div className="ud:px-3 ud:py-1">
          <Button size="sm" variant="ghost" onClick={() => onOpenData(openTarget)}>
            <Database className="ud:h-3.5 ud:w-3.5" />
            {t('到数据页改值')}
          </Button>
        </div>
      )}
    </>
  )
}
