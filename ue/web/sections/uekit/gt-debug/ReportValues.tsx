import { ChevronRight } from 'lucide-react'
import { useState } from 'react'
import { invokesOf } from '../../../../shared/gm/custom.ts'
import { h, t } from '../../../host.ts'
import { canExpand, ValueBrief, ValueTree } from '../value/ValueTree.tsx'
import { stepVars } from './VarsTable.tsx'

/**
 * 报告一行下面的值（分析文档 G4）：调函数的返回值（GameTest 2.2.1 起带类型的 value，旧版只有 returned）
 * 和这一步用到的变量。用户 2026-11-30：排成一行小签「$名字 = 值」，前面写「变量」，缩进跟着所在步骤；
 * 布尔直接写 true / false（以前值树里的叉号夹在名字和值中间，读着像乘号）；对象、数组、表的小签点开是原来的值树。
 * 都没有时不占地方
 */
export function ReportValues({
  project,
  payload,
  indent = 32,
}: {
  project: string
  payload?: Record<string, unknown>
  /** 和这一步的文字对齐的左边距 */
  indent?: number
}) {
  const [open, setOpen] = useState<string>()
  const inv = invokesOf({ payload }).filter((x) => x.value !== undefined || x.returned !== undefined)
  const sv = stepVars(payload)
  if (!inv.length && !sv) return null
  const items: { key: string; name: string; value: unknown }[] = [
    ...inv.map((x, i) => ({
      key: `r${i}`,
      name: inv.length > 1 ? t('返回 · {o}', { o: x.object ?? String(i + 1) }) : t('返回'),
      value: x.value ?? x.returned,
    })),
    ...Object.entries(sv?.vars ?? {}).map(([k, v]) => ({ key: k, name: '$' + k, value: v })),
  ]
  const shown = items.find((x) => x.key === open)
  return (
    <div className="ue:flex ue:flex-col ue:pr-3 ue:pb-1.5" style={{ paddingLeft: indent }}>
      <div className="ue:flex ue:flex-wrap ue:items-center ue:gap-x-1.5 ue:gap-y-1 ue:text-caption">
        {sv && <span className="ue:mr-0.5 ue:text-subtle">{t('变量')}</span>}
        {items.map((x) => (
          <Chip
            key={x.key}
            name={x.name}
            value={x.value}
            open={open === x.key}
            onToggle={() => setOpen(open === x.key ? undefined : x.key)}
          />
        ))}
        {sv?.truncated && <span className="ue:text-subtle">{t('变量太多，只列了一部分')}</span>}
      </div>
      {shown && (
        <div className="ue:mt-1 ue:rounded-md ue:border ue:border-line/70 ue:py-0.5">
          <ValueTree project={project} name={shown.name} value={shown.value} />
        </div>
      )}
    </div>
  )
}

function Chip({ name, value, open, onToggle }: { name: string; value: unknown; open: boolean; onToggle: () => void }) {
  const { cn } = h()
  const can = canExpand(value)
  const body = (
    <>
      <span className="ue:shrink-0 ue:text-muted">{name}</span>
      <span className="ue:shrink-0 ue:text-subtle">=</span>
      <span className="ue:min-w-0 ue:truncate">
        {typeof value === 'boolean' ? <span className="ue:text-fg">{String(value)}</span> : <ValueBrief v={value} />}
      </span>
    </>
  )
  const cls =
    'ue:inline-flex ue:max-w-80 ue:min-w-0 ue:items-center ue:gap-1 ue:rounded-md ue:px-1.5 ue:py-px ue:font-mono'
  if (!can) return <span className={cn(cls, 'ue:bg-hover')}>{body}</span>
  return (
    <button
      type="button"
      aria-expanded={open}
      onClick={onToggle}
      className={cn(cls, open ? 'ue:bg-active' : 'ue:bg-hover ue:hover:bg-active', 'ue:cursor-pointer')}
    >
      <ChevronRight className={cn('ue:h-3 ue:w-3 ue:shrink-0 ue:text-subtle', open && 'ue:rotate-90')} />
      {body}
    </button>
  )
}
