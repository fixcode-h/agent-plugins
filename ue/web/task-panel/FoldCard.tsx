import type { LucideIcon } from 'lucide-react'
import type { ReactNode } from 'react'
import { Collapse } from '@panel/web/src/components/ui/collapse'
import { FoldBar } from '@panel/web/src/components/ui/fold-bar'
import { h } from '../host.ts'

/**
 * 对话右栏的一块：圆角细框的卡片，标题行是面板的折叠条（整行能点、右边的按钮点了不顺带折叠），
 * 折起时标题后跟一句摘要（「视口 · 10:27 截过一张」），展开时内容用面板的高度过渡。
 * 外观跟面板「折叠条」的调节项走（设置 → 组件），这里只管卡片外框
 */
export function FoldCard({
  icon: Icon,
  title,
  count,
  summary,
  actions,
  open,
  onToggle,
  children,
}: {
  icon: LucideIcon
  title: string
  /** 标题旁的灰色数字或短说明 */
  count?: ReactNode
  /** 折起时标题后的一句摘要 */
  summary?: ReactNode
  /** 标题行右边的按钮（展开时才有意义的也可以一直放着） */
  actions?: ReactNode
  open: boolean
  onToggle: () => void
  children: ReactNode
}) {
  const { cn } = h()
  return (
    <section className="ue:shrink-0 ue:overflow-hidden ue:rounded-lg ue:border ue:border-line ue:bg-card">
      <FoldBar
        bare
        open={open}
        onToggle={onToggle}
        hint={false}
        actions={actions && <span className="ue:flex ue:shrink-0 ue:items-center ue:gap-1">{actions}</span>}
        className="ue:min-h-9 ue:px-2.5 ue:text-subtle ue:hover:text-muted"
      >
        <Icon className="ue:h-3.5 ue:w-3.5 ue:shrink-0 ue:text-muted" />
        <span className="ue:shrink-0 ue:text-body ue:font-medium ue:text-fg">{title}</span>
        {count !== undefined && count !== '' && (
          <span className="ue:shrink-0 ue:text-footnote ue:text-subtle">{count}</span>
        )}
        {!open && summary && (
          <span className={cn('ue:min-w-0 ue:truncate ue:text-footnote ue:text-subtle')}>· {summary}</span>
        )}
      </FoldBar>
      <Collapse open={open}>
        <div className="ue:border-t ue:border-line">{children}</div>
      </Collapse>
    </section>
  )
}

/** 标题行右边的小按钮：图标 + 字，和折叠条同高 */
export function BarAction({
  icon: Icon,
  label,
  onClick,
  disabled,
  title,
}: {
  icon: LucideIcon
  label?: string
  onClick: () => void
  disabled?: boolean
  title?: string
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      title={title ?? label}
      aria-label={title ?? label}
      onClick={onClick}
      className="ue:flex ue:h-6 ue:cursor-pointer ue:items-center ue:gap-1 ue:rounded-md ue:px-1.5 ue:text-footnote ue:text-subtle ue:hover:bg-hover ue:hover:text-fg ue:disabled:cursor-default ue:disabled:opacity-50"
    >
      <Icon className="ue:h-3.5 ue:w-3.5" />
      {label}
    </button>
  )
}
