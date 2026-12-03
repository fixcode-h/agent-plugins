import { ChevronDown, Plus, Trash2, X } from 'lucide-react'
import type { DesignImage } from '@shared/design'
import { DATA_TYPES, type DataField, type DataListWidget, type DataSet, type DataType } from '@shared/design-data'
import { Button } from '@/components/ui/button'
import { Input, Select } from '@/components/ui/input'
import { IconButton } from '@/components/ui/icon-button'
import { t } from '@shared/i18n'
import { cn } from '@/lib/utils'
import { Cell, FieldKey, UsedBy, typeLabel } from './DataCell'
import type { FieldUser } from '@shared/data/usage'

/** 数据页里的一张表：表头是字段（类型可改），下面每行一个条目；绑定到哪些列表控件 */

export function SetCard({
  set,
  where,
  bound,
  bindOptions,
  onBind,
  images,
  imageUrl,
  collapsed,
  onToggle,
  onRemove,
  onRename,
  addField,
  removeField,
  editField,
  renameField,
  addRow,
  removeRow,
  setCell,
  rowsOnly,
  users,
  onPickWidget,
}: {
  set: DataSet
  where: string[]
  /** 已经绑在这个集合上的列表控件 */
  bound: DataListWidget[]
  bindOptions: { value: string; label: string; where: { tree: string; id: string } }[]
  onBind: (where: { tree: string; id: string }, key: string) => void
  images: DesignImage[]
  imageUrl: (img: DesignImage) => string | undefined
  /** 折叠后只显示卡片头；不传 onToggle 就不能折叠（数据页一次只看一张表） */
  collapsed?: boolean
  onToggle?: () => void
  /** 只改行（编辑预设时）：字段、绑定在默认数据里改 */
  rowsOnly?: boolean
  /** 字段被哪些控件读：表头下面显示，点了跳到画板 */
  users?: Map<string, FieldUser[]>
  onPickWidget?: (u: FieldUser) => void
  onRemove: () => void
  onRename: (label: string) => void
  addField: () => void
  removeField: (key: string) => void
  editField: (key: string, patch: Partial<DataField>) => void
  renameField?: (key: string, next: string) => void
  addRow: () => void
  removeRow: (i: number) => void
  setCell: (i: number, key: string, value: string | number | boolean) => void
}) {
  const cols = `2rem repeat(${Math.max(1, set.fields.length)}, minmax(112px, 1fr)) 2rem`
  return (
    <section className="ud:overflow-hidden ud:rounded-xl ud:bg-card ud:shadow-card">
      {/* 整行都能折叠/展开；改名输入框和删除按钮阻止冒泡，避免误触 */}
      <header
        className={cn(
          'ud:flex ud:items-center ud:gap-2 ud:px-3 ud:py-2',
          onToggle && 'ud:cursor-pointer',
          !collapsed && 'ud:border-b',
        )}
        onClick={onToggle}
      >
        {onToggle && (
          <IconButton
            label={collapsed ? t('展开集合') : t('收起集合')}
            aria-expanded={!collapsed}
            onClick={(e) => {
              e.stopPropagation()
              onToggle()
            }}
          >
            <ChevronDown className={cn('ud:h-3.5 ud:w-3.5 ud:transition-transform', collapsed && 'ud:-rotate-90')} />
          </IconButton>
        )}
        <Input
          size="xs"
          aria-label={t('集合名称')}
          className="ud:w-[180px] ud:min-w-0 ud:font-medium"
          value={set.label || set.name}
          placeholder={set.name}
          disabled={rowsOnly}
          onClick={(e) => e.stopPropagation()}
          onChange={(e) => onRename(e.target.value)}
        />
        <span className="ud:rounded-sm ud:bg-field ud:px-1.5 ud:py-0.5 ud:font-mono ud:text-caption ud:text-subtle">
          {set.id}
        </span>
        <span hidden={rowsOnly} className="ud:min-w-0 ud:truncate ud:text-caption ud:text-subtle">
          {where.length ? t('用在 {where}', { where: where.join('、') }) : t('还没有控件绑定这个集合')}
        </span>
        <span className="ud:ml-auto ud:shrink-0 ud:text-caption ud:text-subtle">
          {t('{n} 行', { n: set.rows.length })}
        </span>
        {!rowsOnly && (
          <IconButton
            icon={Trash2}
            tone="danger"
            label={t('删除集合')}
            onClick={(e) => {
              e.stopPropagation()
              onRemove()
            }}
          />
        )}
      </header>
      {!collapsed && (
        <>
          <div
            hidden={rowsOnly}
            className="ud:flex ud:flex-wrap ud:items-center ud:gap-1.5 ud:border-b ud:px-3 ud:py-1.5"
          >
            <span className="ud:text-caption ud:text-subtle">{t('绑定到列表控件')}</span>
            {bound.map((w) => (
              <span
                key={w.id}
                className="ud:inline-flex ud:items-center ud:gap-1 ud:rounded-sm ud:bg-field ud:py-0.5 ud:pr-0.5 ud:pl-1.5 ud:text-caption"
              >
                {w.label}
                <IconButton
                  icon={X}
                  size="2xs"
                  tone="danger"
                  label={t('解除绑定')}
                  onClick={() => onBind({ tree: w.tree, id: w.id }, '')}
                  className="ud:h-4 ud:w-4"
                />
              </span>
            ))}
            {bindOptions.length ? (
              <Select
                aria-label={t('绑定到列表控件')}
                size="xs"
                className="ud:ml-auto ud:w-[220px]"
                value=""
                placeholder={t('选择列表控件…')}
                options={bindOptions}
                onChange={(e) => {
                  const hit = bindOptions.find((o) => o.value === e.target.value)
                  if (hit) onBind(hit.where, set.id)
                }}
              />
            ) : (
              <span className="ud:ml-auto ud:text-caption ud:text-subtle">{t('没有可绑定的列表控件')}</span>
            )}
          </div>
          {!set.fields.length ? (
            <div className="ud:px-3 ud:py-4 ud:text-footnote ud:text-muted">
              {t('这个集合还没有字段：加上字段以后，行里的值才能绑定到控件。')}
              <Button className="ud:ml-2" size="sm" variant="ghost" onClick={addField}>
                <Plus className="ud:h-3.5 ud:w-3.5" />
                {t('添加字段')}
              </Button>
            </div>
          ) : (
            <>
              <div
                className="ud:grid ud:items-center ud:gap-1.5 ud:border-b ud:px-3 ud:py-1.5"
                style={{ gridTemplateColumns: cols }}
              >
                <span className="ud:text-caption ud:text-subtle">#</span>
                {set.fields.map((f) => (
                  <FieldHead
                    key={f.key}
                    field={f}
                    readOnly={rowsOnly}
                    users={users?.get(f.key)}
                    onPickWidget={onPickWidget}
                    onRename={renameField && ((k) => renameField(f.key, k))}
                    onEdit={(p) => editField(f.key, p)}
                    onRemove={() => removeField(f.key)}
                  />
                ))}
                {rowsOnly ? (
                  <span />
                ) : (
                  <Button size="sm" variant="ghost" onClick={addField} title={t('添加字段')} aria-label={t('添加字段')}>
                    <Plus className="ud:h-3.5 ud:w-3.5" />
                  </Button>
                )}
              </div>
              <div className="ud:flex ud:flex-col">
                {set.rows.map((row, i) => (
                  <div
                    key={i}
                    className="ud:grid ud:items-center ud:gap-1.5 ud:border-b ud:px-3 ud:py-1 ud:last:border-b-0"
                    style={{ gridTemplateColumns: cols }}
                  >
                    <span className="ud:text-caption ud:text-subtle">{i + 1}</span>
                    {set.fields.map((f) => (
                      <Cell
                        key={f.key}
                        field={f}
                        value={row[f.key]}
                        images={images}
                        imageUrl={imageUrl}
                        onChange={(v) => setCell(i, f.key, v)}
                      />
                    ))}
                    <IconButton icon={Trash2} tone="danger" label={t('删除这一行')} onClick={() => removeRow(i)} />
                  </div>
                ))}
              </div>
              <footer className="ud:flex ud:items-center ud:gap-2 ud:px-3 ud:py-2">
                <Button size="sm" variant="ghost" onClick={addRow}>
                  <Plus className="ud:h-3.5 ud:w-3.5" />
                  {t('添加一行')}
                </Button>
                {!set.rows.length && (
                  <span className="ud:text-caption ud:text-subtle">{t('没有行时，绑定的列表在画板里是空的')}</span>
                )}
              </footer>
            </>
          )}
        </>
      )}
    </section>
  )
}

export function FieldHead({
  field,
  readOnly,
  users,
  onPickWidget,
  onRename,
  onEdit,
  onRemove,
}: {
  field: DataField
  readOnly?: boolean
  users?: FieldUser[]
  onPickWidget?: (u: FieldUser) => void
  onRename?: (key: string) => void
  onEdit: (patch: Partial<DataField>) => void
  onRemove: () => void
}) {
  return (
    <div className="ud:flex ud:min-w-0 ud:items-center ud:gap-1">
      {/* 字段名是控件绑定用的 key：没有控件读它时才能改，改了行里的值跟着搬 */}
      <div className="ud:flex ud:min-w-0 ud:flex-1 ud:flex-col ud:gap-0.5">
        <FieldKey field={field} locked={readOnly || !!users?.length} onRename={onRename} />
        <Select
          aria-label={t('字段类型')}
          className="ud:h-6 ud:min-w-0 ud:text-micro"
          value={field.type}
          disabled={readOnly}
          onChange={(e) => onEdit({ type: e.target.value as DataType })}
          options={DATA_TYPES.map((x) => ({ value: x, label: typeLabel(x) }))}
        />
        <UsedBy users={users} onPick={onPickWidget} />
      </div>
      {!readOnly && <IconButton icon={Trash2} size="2xs" tone="danger" label={t('删除这个字段')} onClick={onRemove} />}
    </div>
  )
}
