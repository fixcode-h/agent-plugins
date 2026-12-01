import { GripVertical, RotateCcw } from 'lucide-react'
import { useState } from 'react'
import { Switch } from '@panel/web/src/components/ui/switch'
import { h, t } from '../host.ts'
import { Card } from '../ui.tsx'
import { TASK_BLOCKS } from './blocks.ts'
import { forgetOpen, saveLayout, useLayout, type BlockPref } from './layout.ts'

/**
 * 「权限与设置」页的「对话右栏」：对话右边「UE」页签显示哪些块、顺序（拖动）、刚打开时展开还是折起。
 * 存在本机（task-panel/layout.ts），所有项目共用；改了右栏马上跟着变
 */
export function TaskPanelSettings() {
  const { ui, cn } = h()
  const list = useLayout()
  const defs = new Map(TASK_BLOCKS.map((d) => [d.id, d]))
  const [drag, setDrag] = useState<string>()
  const [over, setOver] = useState<string>()
  const patch = (id: string, p: Partial<BlockPref>) => saveLayout(list.map((x) => (x.id === id ? { ...x, ...p } : x)))
  const move = (from: string, to: string) => {
    if (from === to) return
    const next = list.filter((x) => x.id !== from)
    const at = next.findIndex((x) => x.id === to)
    const fromIdx = list.findIndex((x) => x.id === from)
    const toIdx = list.findIndex((x) => x.id === to)
    // 往下拖放到目标后面，往上拖放到目标前面
    next.splice(fromIdx < toIdx ? at + 1 : at, 0, list[fromIdx])
    saveLayout(next)
  }
  return (
    <Card
      title={t('对话右栏')}
      aside={
        <ui.Button size="sm" variant="ghost" onClick={() => saveLayout(undefined)}>
          <RotateCcw className="ue:h-3.5 ue:w-3.5" /> {t('恢复默认')}
        </ui.Button>
      }
    >
      <p className="ue:px-4 ue:pt-3 ue:text-footnote ue:text-subtle">
        {t(
          '对话右边「UE」页签显示哪些块。拖动调整顺序；「默认」决定刚打开时展开还是折成一行摘要，之后在右栏里点开、折起会记在本机。',
        )}
      </p>
      <ul className="ue:m-4 ue:flex ue:flex-col ue:divide-y ue:divide-line ue:rounded-lg ue:border ue:border-line">
        {list.map((p) => {
          const d = defs.get(p.id)
          if (!d) return null
          return (
            <li
              key={p.id}
              draggable
              onDragStart={(e) => {
                setDrag(p.id)
                e.dataTransfer.effectAllowed = 'move'
              }}
              onDragOver={(e) => {
                if (!drag) return
                e.preventDefault()
                setOver(p.id)
              }}
              onDragEnd={() => {
                setDrag(undefined)
                setOver(undefined)
              }}
              onDrop={(e) => {
                e.preventDefault()
                if (drag) move(drag, p.id)
                setDrag(undefined)
                setOver(undefined)
              }}
              className={cn(
                'ue:flex ue:items-center ue:gap-3 ue:px-3 ue:py-2.5',
                drag === p.id && 'ue:opacity-50',
                over === p.id && drag !== p.id && 'ue:bg-hover',
              )}
            >
              <GripVertical className="ue:h-4 ue:w-4 ue:shrink-0 ue:cursor-grab ue:text-subtle" />
              <d.icon className="ue:h-4 ue:w-4 ue:shrink-0 ue:text-muted" />
              <div className="ue:min-w-0 ue:flex-1">
                <div className="ue:text-body ue:text-fg">{d.title()}</div>
                <div className="ue:text-caption ue:text-subtle">{d.desc()}</div>
              </div>
              {d.fold === false ? (
                <span className="ue:shrink-0 ue:text-caption ue:text-subtle">{t('不折叠')}</span>
              ) : (
                <ui.Segmented
                  size="sm"
                  value={p.open ? 'open' : 'closed'}
                  onChange={(v: 'open' | 'closed') => {
                    patch(p.id, { open: v === 'open' })
                    forgetOpen(p.id)
                  }}
                  options={[
                    { id: 'open' as const, label: t('展开') },
                    { id: 'closed' as const, label: t('折起') },
                  ]}
                />
              )}
              <Switch
                checked={p.on}
                onCheckedChange={(on) => patch(p.id, { on })}
                aria-label={t('显示「{name}」', { name: d.title() })}
              />
            </li>
          )
        })}
      </ul>
    </Card>
  )
}
