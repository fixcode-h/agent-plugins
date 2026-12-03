import { Check, Trash2 } from 'lucide-react'
import type { DesignImage } from '@shared/design'
import type { DataPreset, DataRow, DataSet } from '@shared/design-data'
import type { FieldUser } from '@shared/data/usage'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { IconButton } from '@/components/ui/icon-button'
import { Checkbox } from '@/components/ui/checkbox'
import { t } from '@shared/i18n'
import { SetCard } from './DataSetCard'
import { RecordCard } from './DataRecordCard'
import { blankRow } from './data-edit'

const noop = () => {}

/**
 * 预设：一种运行状态（满背包、空背包、金币不足……）。只记要换掉的集合的行，没勾的集合用默认数据；
 * 字段在默认数据里改，这里只改值。设成「画板在用」后画板和 AI 截图都按它画
 */
export function PresetCard({
  preset,
  sets,
  active,
  images,
  imageUrl,
  users,
  onPickWidget,
  onActive,
  onChange,
  onRemove,
}: {
  preset: DataPreset
  sets: DataSet[]
  active: boolean
  images: DesignImage[]
  imageUrl: (img: DesignImage) => string | undefined
  users?: Map<string, FieldUser[]>
  onPickWidget?: (u: FieldUser) => void
  onActive: (on: boolean) => void
  onChange: (fn: (p: DataPreset) => DataPreset, key: string) => void
  onRemove: () => void
}) {
  // 预设可能按集合 id 或名字记（AI 写名字更顺手）：读两种，写统一用 id
  const rowsOf = (s: DataSet) => preset.rows[s.id] ?? preset.rows[s.name]
  const setRows = (s: DataSet, rows: DataRow[] | undefined, key: string) =>
    onChange((p) => {
      const next = { ...p.rows }
      delete next[s.name]
      if (rows) next[s.id] = rows
      else delete next[s.id]
      return { ...p, rows: next }
    }, key)
  const editRows = (s: DataSet, fn: (rows: DataRow[]) => DataRow[], key: string) =>
    setRows(s, fn(structuredClone(rowsOf(s) ?? [])), key)
  const setCell = (s: DataSet) => (i: number, key: string, v: DataRow[string]) =>
    editRows(
      s,
      (rows) => {
        const r = rows.length ? rows : [{}]
        return r.map((x, k) => (k === i ? { ...x, [key]: v } : x))
      },
      `preset:${preset.id}:cell:${s.id}:${i}:${key}`,
    )
  const common = { images, imageUrl, users, onPickWidget, rowsOnly: true }
  return (
    <div className="ud:flex ud:flex-col ud:gap-3">
      <section className="ud:flex ud:flex-wrap ud:items-center ud:gap-2 ud:rounded-xl ud:bg-card ud:px-3 ud:py-2 ud:shadow-card">
        <Input
          size="xs"
          aria-label={t('预设名称')}
          className="ud:w-[200px] ud:min-w-0 ud:font-medium"
          value={preset.name}
          onChange={(e) => onChange((p) => ({ ...p, name: e.target.value || p.name }), `preset:${preset.id}:name`)}
        />
        <span className="ud:min-w-0 ud:truncate ud:text-caption ud:text-subtle">
          {t('勾上的集合在这个预设里换成下面的值，没勾的用默认数据')}
        </span>
        <div className="ud:ml-auto ud:flex ud:items-center ud:gap-1">
          {active ? (
            <Button size="sm" variant="secondary" onClick={() => onActive(false)} title={t('画板改回默认数据')}>
              <Check className="ud:h-3.5 ud:w-3.5" />
              {t('画板在用')}
            </Button>
          ) : (
            <Button size="sm" onClick={() => onActive(true)}>
              {t('画板用这个预设')}
            </Button>
          )}
          <IconButton icon={Trash2} tone="danger" label={t('删除预设')} onClick={onRemove} />
        </div>
      </section>
      {sets.map((s) => {
        const rows = rowsOf(s)
        const name = s.label || s.name
        return (
          <div key={s.id} className="ud:flex ud:flex-col ud:gap-1.5">
            <Checkbox
              ariaLabel={t('这个预设换掉 {name}', { name })}
              checked={!!rows}
              // 勾上时从默认数据抄一份过来再改，比从空表开始顺手
              onChange={(on) =>
                setRows(
                  s,
                  on ? structuredClone(s.rows.length ? s.rows : [blankRow(s)]) : undefined,
                  `preset:${preset.id}:use:${s.id}`,
                )
              }
              label={
                <span className="ud:text-footnote">
                  {t('换掉「{name}」', { name })}
                  <span className="ud:ml-1.5 ud:text-caption ud:text-subtle">
                    {s.kind === 'record' ? t('单条数据') : t('表')}
                  </span>
                </span>
              }
            />
            {rows &&
              (s.kind === 'record' ? (
                <RecordCard set={s} row={rows[0]} {...common} setCell={setCell(s)} />
              ) : (
                <SetCard
                  set={{ ...s, rows }}
                  where={[]}
                  bound={[]}
                  bindOptions={[]}
                  onBind={noop}
                  {...common}
                  onRemove={noop}
                  onRename={noop}
                  addField={noop}
                  removeField={noop}
                  editField={noop}
                  addRow={() => editRows(s, (r) => [...r, blankRow(s)], `preset:${preset.id}:row:${s.id}`)}
                  removeRow={(i) =>
                    editRows(s, (r) => r.filter((_, k) => k !== i), `preset:${preset.id}:row:${s.id}:${i}`)
                  }
                  setCell={setCell(s)}
                />
              ))}
          </div>
        )
      })}
    </div>
  )
}
