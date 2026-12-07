import type { MouseEvent, ReactNode } from 'react'
import { h } from '../host.ts'

/**
 * 资源页左栏改动列表共用的小零件：「当前修改」（DirtyList）和「版本管理」（asset-vcs/VcsList）的标题行按钮、行尾小标签。
 * 两块长得一样才像一套，所以放一处，不各写一份
 */

export type ChipTone = 'add' | 'mod' | 'del' | 'warn'

/** 标题行和悬停行上的小按钮 */
export function Mini({
  icon,
  children,
  title,
  border,
  disabled,
  onClick,
}: {
  icon?: ReactNode
  children?: ReactNode
  title?: string
  border?: boolean
  disabled?: boolean
  onClick: (e: MouseEvent) => void
}) {
  const { cn } = h()
  return (
    <button
      type="button"
      title={title}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        'ue:inline-flex ue:h-6 ue:shrink-0 ue:cursor-pointer ue:items-center ue:gap-1 ue:rounded-md ue:px-1.5 ue:text-caption ue:whitespace-nowrap ue:text-muted ue:hover:bg-hover ue:hover:text-fg ue:disabled:cursor-default ue:disabled:opacity-40 ue:[&>svg]:h-3.5 ue:[&>svg]:w-3.5',
        border && 'ue:border ue:border-line',
      )}
    >
      {icon}
      {children}
    </button>
  )
}

export function Chip({ tone, title, children }: { tone?: ChipTone; title?: string; children: ReactNode }) {
  const { cn } = h()
  return (
    <span
      title={title}
      className={cn(
        'ue:inline-flex ue:h-[18px] ue:items-center ue:gap-0.5 ue:rounded-(--c-badge-radius) ue:px-1.5 ue:text-caption ue:whitespace-nowrap',
        tone === 'add'
          ? 'ue:bg-[color-mix(in_oklab,var(--c-grid-added)_14%,transparent)] ue:text-[var(--c-grid-added)]'
          : tone === 'mod'
            ? 'ue:bg-[color-mix(in_oklab,var(--c-grid-edited)_16%,transparent)] ue:text-fg'
            : tone === 'del'
              ? 'ue:bg-[color-mix(in_oklab,var(--c-grid-removed)_13%,transparent)] ue:text-[var(--c-grid-removed)]'
              : tone === 'warn'
                ? 'ue:bg-[color-mix(in_oklab,var(--warning)_15%,transparent)] ue:text-warning'
                : 'ue:bg-sel ue:text-muted',
      )}
    >
      {children}
    </span>
  )
}
