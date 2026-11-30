import type { EditResult, GtPath, GtScript } from '../../../../../shared/gt-script/index.ts'
import { h, t } from '../../../../host.ts'
import { openMenuAt } from '@panel/web/src/components/ui/item-menu'
import { blockUi, TONE_TEXT, type InsertItem } from '../../gt-blocks/index.ts'
import { GT_STEPS_MIME } from '../../gt-flow/dnd.ts'
import { insertPlace, insertStep } from '../insert-menu.ts'
import { cellItems, cellLook, cellMatches, paletteCells, TONE_SOFT, type PaletteCell } from './palette.ts'
import './palette-ue.ts'

/**
 * 节点格子（GameTest 左栏底部的「节点」块，编辑器用 portal 画进去）：紧凑图标格（全面审视 U5：以前两列大按钮占左栏四成高，
 * 场景多时列表被挤到几行），按宽度自动排 3–5 列，图标在上、名字在下，名字放不下时悬停看全名。点一下插到选中步骤后面（一格多项时从格子下沿弹菜单选），
 * 拖到流程图的连线「+」或空槽上插在那里（拖的是这一格第一项）
 */
export function PaletteGrid({
  doc,
  selected,
  onChange,
  onSelect,
  q,
}: {
  doc: GtScript
  selected: GtPath[]
  onChange: (r: EditResult | GtScript | undefined, what?: string) => boolean
  onSelect: (paths: GtPath[]) => void
  q: string
}) {
  const { cn } = h()
  const list = paletteCells().filter((c) => cellMatches(c, q))
  if (!list.length) return <div className="ue:px-1 ue:py-1 ue:text-footnote ue:text-subtle">{t('没有对上的节点')}</div>

  const put = (it: InsertItem) => {
    const { slot, index } = insertPlace(doc, selected[0])
    onChange(insertStep(doc, slot, index, it.make()), t('插不进这里'))
  }

  const click = (c: PaletteCell, el: HTMLElement) => {
    if (c.run) return c.run({ doc, apply: (d: GtScript) => onChange(d), deselect: () => onSelect([]) })
    const items = cellItems(c)
    if (items.length === 1) return put(items[0])
    openMenuAt(
      el,
      items.map((it) => ({
        label: it.label(),
        icon: blockUi(it.action).icon,
        hint: `/${it.slash}`,
        onClick: () => put(it),
      })),
    )
  }

  return (
    <div className="ue:grid ue:grid-cols-[repeat(auto-fill,minmax(64px,1fr))] ue:gap-1">
      {list.map((c) => {
        const { icon: Icon, tone } = cellLook(c)
        const first = c.run ? undefined : cellItems(c)[0]
        const empty = !c.run && !first
        return (
          <button
            key={c.id}
            type="button"
            disabled={empty}
            draggable={!!first}
            title={[c.label(), first?.hint?.()].filter(Boolean).join('：')}
            onClick={(e) => click(c, e.currentTarget)}
            onDragStart={(e) => {
              if (!first) return e.preventDefault()
              e.dataTransfer.setData(GT_STEPS_MIME, JSON.stringify([first.make()]))
              e.dataTransfer.effectAllowed = 'copy'
            }}
            className={cn(
              'ue:flex ue:h-12 ue:min-w-0 ue:flex-col ue:items-center ue:justify-center ue:gap-1 ue:rounded-(--c-row-radius) ue:border ue:border-line ue:bg-panel ue:px-1 ue:text-caption ue:text-muted ue:transition-colors',
              empty ? 'ue:cursor-not-allowed ue:opacity-50' : 'ue:cursor-pointer ue:hover:bg-sel/60',
            )}
          >
            <span
              className={cn(
                'ue:flex ue:h-5 ue:w-5 ue:shrink-0 ue:items-center ue:justify-center ue:rounded',
                TONE_SOFT[tone],
              )}
            >
              <Icon className={cn('ue:h-3.5 ue:w-3.5', TONE_TEXT[tone])} />
            </span>
            <span className="ue:w-full ue:min-w-0 ue:truncate ue:text-center">{c.label()}</span>
          </button>
        )
      })}
    </div>
  )
}
