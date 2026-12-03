import { useState } from 'react'
import type { DesignImage } from '@shared/design'
import type { DataField, DataType } from '@shared/design-data'
import { Input, Select } from '@/components/ui/input'
import { Checkbox } from '@/components/ui/checkbox'
import { t } from '@shared/i18n'
import { Thumb } from './fields'
import type { FieldUser } from '@shared/data/usage'

/** 数据页的单元格：按字段类型给输入框、开关、图片下拉、取色；表和单条数据共用 */

/** 字段类型的界面名：写成字面量，漏翻检查才能对上 */
export const typeLabel = (x: DataType) =>
  ({
    string: t('文字'),
    number: t('数字'),
    boolean: t('开关'),
    image: t('图片'),
    color: t('颜色'),
  })[x]

export function Cell({
  field,
  value,
  images,
  imageUrl,
  onChange,
}: {
  field: DataField
  value: string | number | boolean | undefined
  images: DesignImage[]
  imageUrl: (img: DesignImage) => string | undefined
  onChange: (v: string | number | boolean) => void
}) {
  if (field.type === 'boolean')
    return (
      <Checkbox
        ariaLabel={field.label || field.key}
        checked={value === true || value === 'true'}
        onChange={onChange}
        label={
          <span className="ud:text-footnote ud:text-muted">
            {value === true || value === 'true' ? t('是') : t('否')}
          </span>
        }
        className="ud:h-7 ud:items-center ud:gap-1.5"
      />
    )
  if (field.type === 'number')
    return (
      <Input
        size="xs"
        type="number"
        aria-label={field.label || field.key}
        className="ud:min-w-0"
        value={typeof value === 'number' ? value : Number(value) || 0}
        onChange={(e) => onChange(Number(e.target.value) || 0)}
      />
    )
  if (field.type === 'image') {
    const cur = typeof value === 'string' ? value : ''
    const img = cur.startsWith('img:') ? images.find((i) => i.id === cur.slice(4)) : undefined
    return (
      <div className="ud:flex ud:min-w-0 ud:items-center ud:gap-1">
        {img && <Thumb src={imageUrl(img)} className="ud:h-6 ud:w-6" />}
        <Select
          aria-label={field.label || field.key}
          size="xs"
          className="ud:min-w-0"
          value={cur}
          onChange={(e) => onChange(e.target.value)}
          options={[{ value: '', label: t('（空）') }, ...images.map((i) => ({ value: `img:${i.id}`, label: i.name }))]}
        />
      </div>
    )
  }
  if (field.type === 'color')
    return (
      <div className="ud:flex ud:min-w-0 ud:items-center ud:gap-1">
        <input
          type="color"
          aria-label={field.label || field.key}
          className="ud:h-7 ud:w-7 ud:shrink-0 ud:cursor-pointer ud:rounded-md ud:border ud:border-line-strong ud:bg-field ud:p-0"
          value={/^#[0-9a-f]{6}/i.test(String(value ?? '')) ? String(value).slice(0, 7) : '#ffffff'}
          onChange={(e) => onChange(`${e.target.value.toUpperCase()}FF`)}
        />
        <Input
          size="xs"
          aria-label={t('{name} 颜色值', { name: field.label || field.key })}
          className="ud:min-w-0 ud:font-mono"
          value={String(value ?? '')}
          onChange={(e) => onChange(e.target.value)}
        />
      </div>
    )
  return (
    <Input
      size="xs"
      aria-label={field.label || field.key}
      className="ud:min-w-0"
      value={String(value ?? '')}
      onChange={(e) => onChange(e.target.value)}
    />
  )
}

/** 字段被哪些控件读：点了跳到画板选中那个控件（「用在」双向跳转的这一头） */
export function UsedBy({ users, onPick }: { users?: FieldUser[]; onPick?: (u: FieldUser) => void }) {
  if (!users?.length) return <span className="ud:truncate ud:text-micro ud:text-subtle">{t('没有控件读它')}</span>
  return (
    <span className="ud:flex ud:min-w-0 ud:flex-wrap ud:gap-0.5">
      {users.map((u) => (
        <button
          key={`${u.tree}:${u.id}:${u.prop}`}
          type="button"
          title={t('{widget} 的 {prop}，点了到画板上选中它', { widget: u.label, prop: u.prop })}
          onClick={() => onPick?.(u)}
          className="ud:max-w-full ud:cursor-pointer ud:truncate ud:rounded-sm ud:bg-accent-soft/60 ud:px-1 ud:text-micro ud:text-accent-text ud:hover:bg-accent-soft"
        >
          {u.label}
        </button>
      ))}
    </span>
  )
}

/**
 * 字段名（控件绑定用的 key）：松手或回车才改，改名时行里的值跟着搬；
 * 已经有控件读它时改名会断开绑定，所以只在没人读时可改（有人读时悬停说明）
 */
export function FieldKey({
  field,
  locked,
  onRename,
}: {
  field: DataField
  locked?: boolean
  onRename?: (key: string) => void
}) {
  const [draft, setDraft] = useState<string | null>(null)
  const commit = () => {
    const v = (draft ?? '').trim()
    setDraft(null)
    if (v && v !== field.key && /^[A-Za-z_][A-Za-z0-9_]*$/.test(v)) onRename?.(v)
  }
  if (locked || !onRename)
    return (
      <span
        className="ud:truncate ud:font-mono ud:text-caption ud:text-muted"
        title={
          locked
            ? t('已经有控件读这个字段，改名会断开绑定：先在属性面板解绑再改')
            : [field.label, field.widget].filter(Boolean).join(' · ') || field.key
        }
      >
        {field.key}
      </span>
    )
  return (
    <Input
      size="xs"
      aria-label={t('字段名')}
      title={t('英文字母、数字、下划线，控件按它绑定')}
      className="ud:h-6 ud:min-w-0 ud:font-mono ud:text-caption"
      value={draft ?? field.key}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') commit()
        if (e.key === 'Escape') setDraft(null)
      }}
    />
  )
}
