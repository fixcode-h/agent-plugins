import { Plus, Trash2 } from 'lucide-react'
import type { DesignImage } from '@shared/design'
import { DATA_TYPES, type DataField, type DataRow, type DataSet, type DataType } from '@shared/design-data'
import type { FieldUser } from '@shared/data/usage'
import { Button } from '@/components/ui/button'
import { Input, Select } from '@/components/ui/input'
import { IconButton } from '@/components/ui/icon-button'
import { t } from '@shared/i18n'
import { Cell, FieldKey, UsedBy, typeLabel } from './DataCell'

/**
 * 单条数据：只有一行，按「字段 · 类型 · 值 · 谁在读」一行一个字段地编辑。
 * 标题、金币、头像、血条这类单个控件读它（属性面板「数据」分组里选字段）；
 * 编辑预设时传 rowsOnly，只改值，字段在默认数据里改
 */
export function RecordCard({
  set,
  row,
  where,
  images,
  imageUrl,
  users,
  onPickWidget,
  rowsOnly,
  onRename,
  onRemove,
  addField,
  removeField,
  editField,
  renameField,
  setCell,
}: {
  set: DataSet
  /** 要编辑的那一行，默认是集合自己的第一行（预设里传预设的行） */
  row?: DataRow
  where?: string[]
  images: DesignImage[]
  imageUrl: (img: DesignImage) => string | undefined
  users?: Map<string, FieldUser[]>
  onPickWidget?: (u: FieldUser) => void
  rowsOnly?: boolean
  onRename?: (label: string) => void
  onRemove?: () => void
  addField?: () => void
  removeField?: (key: string) => void
  editField?: (key: string, patch: Partial<DataField>) => void
  renameField?: (key: string, next: string) => void
  setCell: (i: number, key: string, value: DataRow[string]) => void
}) {
  const values = row ?? set.rows[0] ?? {}
  // 数据页夹在控件树和对话之间常常只有四五百像素宽：列宽按窄的时候也放得下来定
  const cols = rowsOnly
    ? 'minmax(80px, 160px) minmax(120px, 1fr) minmax(64px, 0.6fr)'
    : 'minmax(80px, 160px) 84px minmax(120px, 1fr) minmax(64px, 0.6fr) 1.5rem'
  return (
    <section className="ud:overflow-hidden ud:rounded-xl ud:bg-card ud:shadow-card">
      {!rowsOnly && (
        <header className="ud:flex ud:items-center ud:gap-2 ud:border-b ud:px-3 ud:py-2">
          <Input
            size="xs"
            aria-label={t('集合名称')}
            className="ud:w-[160px] ud:min-w-0 ud:shrink ud:font-medium"
            value={set.label || set.name}
            placeholder={set.name}
            onChange={(e) => onRename?.(e.target.value)}
          />
          <span className="ud:rounded-sm ud:bg-field ud:px-1.5 ud:py-0.5 ud:font-mono ud:text-caption ud:text-subtle">
            {set.id}
          </span>
          <span className="ud:min-w-0 ud:truncate ud:text-caption ud:text-subtle">
            {where?.length
              ? t('{where} 里优先读它', { where: where.join('、') })
              : t('整个界面都能读，同名字段以离控件近的为准')}
          </span>
          <IconButton icon={Trash2} tone="danger" label={t('删除集合')} onClick={onRemove} className="ud:ml-auto" />
        </header>
      )}
      {!set.fields.length ? (
        <div className="ud:px-3 ud:py-4 ud:text-footnote ud:text-muted">
          {t('还没有字段：加一个字段，再到属性面板「数据」分组里让控件读它。')}
          {addField && (
            <Button className="ud:ml-2" size="sm" variant="ghost" onClick={addField}>
              <Plus className="ud:h-3.5 ud:w-3.5" />
              {t('添加字段')}
            </Button>
          )}
        </div>
      ) : (
        <>
          <div
            className="ud:grid ud:items-center ud:gap-2 ud:border-b ud:px-3 ud:py-1 ud:text-caption ud:text-subtle"
            style={{ gridTemplateColumns: cols }}
          >
            <span>{t('字段')}</span>
            {!rowsOnly && <span>{t('类型')}</span>}
            <span>{t('值')}</span>
            <span>{t('谁在读')}</span>
            {!rowsOnly && <span />}
          </div>
          {set.fields.map((f) => {
            const who = users?.get(f.key)
            return (
              <div
                key={f.key}
                className="ud:grid ud:items-center ud:gap-2 ud:border-b ud:px-3 ud:py-1 ud:last:border-b-0"
                style={{ gridTemplateColumns: cols }}
              >
                <FieldKey
                  field={f}
                  locked={rowsOnly || !!who?.length}
                  onRename={renameField && ((k) => renameField(f.key, k))}
                />
                {!rowsOnly && (
                  <Select
                    aria-label={t('字段类型')}
                    size="xs"
                    className="ud:min-w-0"
                    value={f.type}
                    onChange={(e) => editField?.(f.key, { type: e.target.value as DataType })}
                    options={DATA_TYPES.map((x) => ({ value: x, label: typeLabel(x) }))}
                  />
                )}
                <Cell
                  field={f}
                  value={values[f.key]}
                  images={images}
                  imageUrl={imageUrl}
                  onChange={(v) => setCell(0, f.key, v)}
                />
                <UsedBy users={who} onPick={onPickWidget} />
                {!rowsOnly && (
                  <IconButton
                    icon={Trash2}
                    size="2xs"
                    tone="danger"
                    label={t('删除这个字段')}
                    onClick={() => removeField?.(f.key)}
                  />
                )}
              </div>
            )
          })}
          {addField && !rowsOnly && (
            <footer className="ud:px-3 ud:py-2">
              <Button size="sm" variant="ghost" onClick={addField}>
                <Plus className="ud:h-3.5 ud:w-3.5" />
                {t('添加字段')}
              </Button>
            </footer>
          )}
        </>
      )}
    </section>
  )
}
