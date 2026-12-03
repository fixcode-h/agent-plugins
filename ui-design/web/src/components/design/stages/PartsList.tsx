import { useState } from 'react'
import { ChevronDown, ChevronRight, Scissors } from 'lucide-react'
import { t } from '@shared/i18n'
import { PARTS_MIN_SCORE, partNeedsLook, type PartsElement, type PartsManifest } from '@shared/parts/schema'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Segmented } from '@/components/ui/segmented'
import type { PartsAction } from '../PartsStrip'

/**
 * 拆件页（原画面板的第二页）：切好的件按类型分组，缩略图、名字、来源、对位分；
 * 筛「要看」只列对位分低、没找到位置的。选中一件和模板上的框一起高亮，下面是它的详情
 */

const GROUPS: { id: string; label: () => string; kinds: PartsElement['kind'][] }[] = [
  { id: 'box', label: () => t('容器'), kinds: ['background', 'panel', 'frame'] },
  { id: 'button', label: () => t('按钮'), kinds: ['button'] },
  { id: 'tab', label: () => t('页签'), kinds: ['tab'] },
  { id: 'slot', label: () => t('格子'), kinds: ['slot'] },
  { id: 'bar', label: () => t('进度条'), kinds: ['bar'] },
  { id: 'icon', label: () => t('图标和装饰'), kinds: ['icon', 'deco', 'portrait'] },
  { id: 'text', label: () => t('文字'), kinds: ['text'] },
]

const STATE_LABEL: Record<string, () => string> = {
  normal: () => t('常态'),
  hover: () => t('悬停'),
  pressed: () => t('按下'),
  disabled: () => t('禁用'),
  selected: () => t('选中'),
}

/** 一件的来源：拆解图第几张第几块、从原画抠的 */
function fromText(e: PartsElement, m: PartsManifest) {
  if (e.kind === 'text') return t('文字，不切图')
  if (e.from === 'concept') return t('从原画抠的')
  if (e.from !== 'sheet') return e.from
  const i = m.sheets.findIndex((s) => s.id === e.sheet)
  return e.blocks?.length
    ? t('拆解图 {n} 块 {b}', { n: i + 1, b: e.blocks.join('、') })
    : t('拆解图 {n}', { n: Math.max(1, i + 1) })
}

const scoreText = (e: PartsElement) =>
  e.kind === 'text' ? '' : e.score === undefined ? t('未对位') : e.score.toFixed(2)

export function PartsList({
  parts,
  busy,
  fileUrl,
  active,
  onActive,
  onAction,
}: {
  parts: PartsManifest
  busy: boolean
  fileUrl: (file: string) => string
  active: string
  onActive: (id: string) => void
  onAction: (a: PartsAction) => void
}) {
  const [filter, setFilter] = useState<'all' | 'look'>('all')
  const [closed, setClosed] = useState<string[]>([])
  const look = parts.elements.filter(partNeedsLook)
  const list = filter === 'look' ? look : parts.elements
  const sel = parts.elements.find((e) => e.id === active)
  const canRecut = !busy && parts.status !== 'confirmed'
  return (
    <div className="ud:flex ud:min-h-0 ud:flex-1 ud:flex-col">
      <div className="ud:flex ud:shrink-0 ud:items-center ud:gap-2 ud:border-b ud:px-3 ud:py-2">
        <Segmented
          size="sm"
          label={t('显示哪些件')}
          value={filter}
          onChange={setFilter}
          options={[
            { id: 'all', label: t('全部 {n}', { n: parts.elements.length }) },
            { id: 'look', label: t('要看 {n}', { n: look.length }), disabled: !look.length },
          ]}
        />
        <span className="ud:flex-1" />
        {canRecut && (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => onAction('recut')}
            title={t('拆解图不变，让 AI 重新切件、对位')}
          >
            <Scissors className="ud:h-3.5 ud:w-3.5" />
            {t('重切')}
          </Button>
        )}
      </div>
      <div className="ud:min-h-0 ud:flex-1 ud:overflow-y-auto ud:py-1" data-parts-list>
        {!list.length && (
          <p className="ud:px-3 ud:py-4 ud:text-center ud:text-caption ud:text-subtle">
            {filter === 'look' ? t('没有要看的件') : t('还没切出件')}
          </p>
        )}
        {GROUPS.map((g) => {
          const items = list.filter((e) => g.kinds.includes(e.kind))
          if (!items.length) return null
          const open = !closed.includes(g.id)
          return (
            <div key={g.id}>
              <button
                type="button"
                onClick={() => setClosed((c) => (open ? [...c, g.id] : c.filter((x) => x !== g.id)))}
                className="ud:flex ud:w-full ud:cursor-pointer ud:items-center ud:gap-1 ud:px-2 ud:py-1 ud:text-caption ud:text-subtle ud:hover:text-fg"
              >
                {open ? <ChevronDown className="ud:h-3.5 ud:w-3.5" /> : <ChevronRight className="ud:h-3.5 ud:w-3.5" />}
                {g.label()} {items.length}
              </button>
              {open &&
                items.map((e) => {
                  const file = e.states.normal ?? Object.values(e.states)[0]
                  const bad = partNeedsLook(e)
                  return (
                    <button
                      key={e.id}
                      type="button"
                      aria-pressed={e.id === active}
                      onClick={() => onActive(e.id === active ? '' : e.id)}
                      title={e.note || e.name}
                      className={cn(
                        'ud:flex ud:w-full ud:cursor-pointer ud:items-center ud:gap-2 ud:px-3 ud:py-1.5 ud:text-left ud:hover:bg-hover',
                        e.id === active && 'ud:bg-sel',
                      )}
                    >
                      <span className="ud:grid ud:h-8 ud:w-8 ud:shrink-0 ud:place-items-center ud:overflow-hidden ud:rounded ud:bg-canvas-checker">
                        {file ? (
                          <img
                            src={fileUrl(file)}
                            alt=""
                            draggable={false}
                            className="ud:max-h-8 ud:max-w-8 ud:object-contain"
                          />
                        ) : (
                          <span className="ud:text-caption ud:text-canvas-subtle">Aa</span>
                        )}
                      </span>
                      <span className="ud:flex ud:min-w-0 ud:flex-1 ud:flex-col">
                        <span className="ud:truncate ud:text-footnote ud:text-fg">{e.name || e.id}</span>
                        <span className="ud:truncate ud:text-caption ud:text-subtle">
                          {[
                            e.nineSlice ? t('九宫格') : '',
                            e.instances.length ? t('×{n}', { n: e.instances.length + 1 }) : '',
                            Object.keys(e.states).length > 1
                              ? Object.keys(e.states)
                                  .map((s) => STATE_LABEL[s]?.() ?? s)
                                  .join('·')
                              : '',
                            fromText(e, parts),
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        </span>
                      </span>
                      <span
                        className={cn(
                          'ud:shrink-0 ud:rounded ud:px-1 ud:text-caption ud:tabular-nums',
                          bad ? 'ud:bg-danger/15 ud:text-danger' : 'ud:text-success',
                        )}
                      >
                        {scoreText(e)}
                      </span>
                    </button>
                  )
                })}
            </div>
          )
        })}
      </div>
      {sel && (
        <div
          className="ud:flex ud:shrink-0 ud:flex-col ud:gap-1 ud:border-t ud:px-3 ud:py-2.5 ud:text-footnote"
          data-part-detail
        >
          <span className="ud:font-medium ud:text-fg">{sel.name || sel.id}</span>
          <dl className="ud:grid ud:grid-cols-[3.5rem_1fr] ud:gap-x-2 ud:gap-y-1 ud:text-caption">
            <dt className="ud:text-subtle">{t('类型')}</dt>
            <dd className="ud:text-fg">
              {sel.kind}
              {sel.nineSlice ? ` · ${t('九宫格')}` : ''}
            </dd>
            {sel.box && (
              <>
                <dt className="ud:text-subtle">{t('位置')}</dt>
                <dd className="ud:text-fg ud:tabular-nums">
                  {sel.box.x}, {sel.box.y} · {sel.box.w}×{sel.box.h}
                </dd>
              </>
            )}
            {sel.instances.length > 0 && (
              <>
                <dt className="ud:text-subtle">{t('重复')}</dt>
                <dd className="ud:text-fg">{t('共 {n} 处', { n: sel.instances.length + 1 })}</dd>
              </>
            )}
            {Object.keys(sel.states).length > 0 && (
              <>
                <dt className="ud:text-subtle">{t('状态')}</dt>
                <dd className="ud:text-fg">
                  {Object.keys(sel.states)
                    .map((s) => STATE_LABEL[s]?.() ?? s)
                    .join('、')}
                </dd>
              </>
            )}
            <dt className="ud:text-subtle">{t('来源')}</dt>
            <dd className="ud:text-fg">{fromText(sel, parts)}</dd>
            {sel.kind !== 'text' && (
              <>
                <dt className="ud:text-subtle">{t('对位')}</dt>
                <dd className={cn(partNeedsLook(sel) ? 'ud:text-danger' : 'ud:text-fg')}>
                  {sel.score === undefined
                    ? t('还没对位')
                    : sel.score < PARTS_MIN_SCORE
                      ? t('{s}，偏低，在对话里说要怎么改', { s: sel.score.toFixed(2) })
                      : sel.score.toFixed(2)}
                </dd>
              </>
            )}
            {sel.note && (
              <>
                <dt className="ud:text-subtle">{t('备注')}</dt>
                <dd className="ud:text-fg">{sel.note}</dd>
              </>
            )}
          </dl>
        </div>
      )}
    </div>
  )
}
