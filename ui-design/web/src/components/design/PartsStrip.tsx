import { useState } from 'react'
import { Check, Loader2, RefreshCw, Scissors } from 'lucide-react'
import { t } from '@shared/i18n'
import { PARTS_MIN_SCORE, partNeedsLook, type PartsElement, type PartsManifest } from '@shared/parts/schema'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'

/**
 * 拆件：模板确认后 GPT 出拆解图、设计 AI 切件对位，切完停下等用户看一眼再拼界面。
 * PartsOverlay 把每件的位置画在模板上（选中的那件写名字），PartsStrip 是模板下面的一行：
 * 进度说明、确认 / 重切按钮和件的缩略图（「要看」的排在前面）
 */

export type PartsAction = 'confirm' | 'recut' | 'resheet'

/** 件的框颜色：容器、按钮、图标、文字分开；对位分低的一律红色 */
const tone = (e: PartsElement) =>
  partNeedsLook(e)
    ? 'ud:border-danger'
    : e.kind === 'text'
      ? 'ud:border-canvas-subtle ud:border-dashed'
      : e.kind === 'icon' || e.kind === 'deco' || e.kind === 'portrait'
        ? 'ud:border-success'
        : e.kind === 'button' || e.kind === 'tab'
          ? 'ud:border-warning'
          : 'ud:border-accent'

export function PartsOverlay({
  parts,
  k,
  active,
  onActive,
}: {
  parts: PartsManifest
  /** 屏幕像素 / 原画像素 */
  k: number
  active: string
  onActive: (id: string) => void
}) {
  return (
    <div className="ud:pointer-events-none ud:absolute ud:inset-0">
      {parts.elements.flatMap((e) =>
        e.box
          ? [e.box, ...e.instances.map((p) => ({ ...e.box!, x: p.x, y: p.y }))].map((b, i) => (
              <button
                key={`${e.id}:${i}`}
                type="button"
                onClick={() => onActive(e.id === active ? '' : e.id)}
                title={`${e.name || e.id}${e.score !== undefined ? ` · ${e.score.toFixed(2)}` : ''}`}
                className={cn(
                  'ud:pointer-events-auto ud:absolute ud:cursor-pointer ud:rounded-sm ud:border',
                  tone(e),
                  e.id === active ? 'ud:border-2 ud:bg-accent/15' : 'ud:opacity-70 ud:hover:opacity-100',
                  i > 0 && 'ud:border-dashed',
                )}
                style={{ left: b.x * k, top: b.y * k, width: b.w * k, height: b.h * k }}
              >
                {e.id === active && i === 0 && (
                  <span className="ud:absolute ud:-top-5 ud:left-0 ud:rounded ud:bg-canvas-bar ud:px-1 ud:text-caption ud:whitespace-nowrap ud:text-canvas-strong">
                    {e.name || e.id}
                  </span>
                )}
              </button>
            ))
          : [],
      )}
    </div>
  )
}

export function PartsStrip({
  parts,
  busy,
  fileUrl,
  active,
  onActive,
  onAction,
  thumbs = true,
}: {
  parts?: PartsManifest
  /** AI 正在跑（出拆解图、切件或拼界面） */
  busy: boolean
  fileUrl: (file: string) => string
  active: string
  onActive: (id: string) => void
  onAction: (a: PartsAction) => void
  /** 下面列缩略图；原画面板右侧有拆件列表时不列，只留说明和按钮 */
  thumbs?: boolean
}) {
  const [onlyLook, setOnlyLook] = useState(false)
  const list = [...(parts?.elements ?? [])].sort((a, b) => Number(partNeedsLook(b)) - Number(partNeedsLook(a)))
  const look = list.filter(partNeedsLook).length
  const shown = onlyLook ? list.filter(partNeedsLook) : list
  const status = parts?.status
  const hint = busy
    ? status === 'confirmed'
      ? t('AI 正在按件拼界面…')
      : t('GPT 在出拆解图、AI 在切件对位，切完会停下来等你看')
    : !parts
      ? t('确认模板后先拆件：GPT 出拆解图，AI 切成一件件素材贴回原画')
      : status === 'review'
        ? look
          ? t('切好 {n} 件，{m} 件要看一眼（红框）。有问题直接在对话里说，没问题就确认', { n: list.length, m: look })
          : t('切好 {n} 件，都对上了位置。有问题直接在对话里说，没问题就确认', { n: list.length })
        : status === 'built'
          ? t('已经按这 {n} 件拼好界面', { n: list.length })
          : status === 'confirmed'
            ? t('件已确认，下一轮按件拼界面')
            : t('还没切件：在对话里让 AI 切件，或点「重新切件」')
  return (
    <div className="ud:flex ud:shrink-0 ud:flex-col ud:gap-1.5 ud:px-3 ud:pb-1.5" data-parts-strip>
      <div className="ud:flex ud:flex-wrap ud:items-center ud:justify-center ud:gap-x-2 ud:gap-y-1">
        {busy && <Loader2 className="ud:h-3.5 ud:w-3.5 ud:animate-spin ud:text-canvas-subtle" />}
        <p className="ud:text-center ud:text-caption ud:text-canvas-subtle">{hint}</p>
        {!busy && status === 'review' && (
          <Button size="sm" onClick={() => onAction('confirm')}>
            <Check className="ud:h-3.5 ud:w-3.5" />
            {t('确认件，开始拼界面')}
          </Button>
        )}
        {!busy && parts && status !== 'confirmed' && (
          <Button
            size="sm"
            variant="on-canvas"
            onClick={() => onAction('recut')}
            title={t('拆解图不变，让 AI 重新切件、对位')}
          >
            <Scissors className="ud:h-3.5 ud:w-3.5" />
            {t('重新切件')}
          </Button>
        )}
        {!busy && parts && status !== 'confirmed' && parts.source.sheets !== 'none' && (
          <Button
            size="sm"
            variant="on-canvas"
            onClick={() => onAction('resheet')}
            title={t('让 GPT 重出拆解图，再重新切件')}
          >
            <RefreshCw className="ud:h-3.5 ud:w-3.5" />
            {t('重出拆解图')}
          </Button>
        )}
        {thumbs && look > 0 && (
          <Button size="sm" variant="on-canvas" aria-pressed={onlyLook} onClick={() => setOnlyLook((x) => !x)}>
            {onlyLook ? t('显示全部') : t('只看要看的（{n}）', { n: look })}
          </Button>
        )}
      </div>
      {thumbs && shown.length > 0 && (
        <div className="ud:flex ud:gap-1.5 ud:overflow-x-auto ud:pb-1">
          {shown.map((e) => {
            const file = e.states.normal
            return (
              <button
                key={e.id}
                type="button"
                onClick={() => onActive(e.id === active ? '' : e.id)}
                aria-pressed={e.id === active}
                title={[
                  e.name || e.id,
                  e.kind,
                  e.from === 'concept' ? t('从原画抠的') : '',
                  e.score !== undefined ? t('对位 {s}', { s: e.score.toFixed(2) }) : t('还没对位'),
                  Object.keys(e.states).length > 1 ? t('{n} 个状态', { n: Object.keys(e.states).length }) : '',
                ]
                  .filter(Boolean)
                  .join(' · ')}
                className={cn(
                  'ud:flex ud:w-20 ud:shrink-0 ud:cursor-pointer ud:flex-col ud:items-center ud:gap-0.5 ud:rounded-md ud:p-1 ud:hover:bg-canvas-hover',
                  e.id === active && 'ud:bg-canvas-sel',
                )}
              >
                <span className="ud:grid ud:h-12 ud:w-full ud:place-items-center ud:rounded ud:bg-canvas-checker">
                  {file ? (
                    <img
                      src={fileUrl(file)}
                      alt=""
                      className="ud:max-h-11 ud:max-w-full ud:object-contain"
                      draggable={false}
                    />
                  ) : (
                    <span className="ud:text-caption ud:text-canvas-subtle">{e.kind === 'text' ? 'Aa' : '—'}</span>
                  )}
                </span>
                <span className="ud:w-full ud:truncate ud:text-caption ud:text-canvas-fg">{e.name || e.id}</span>
                <span
                  className={cn(
                    'ud:text-caption ud:tabular-nums',
                    partNeedsLook(e) ? 'ud:text-danger' : 'ud:text-canvas-subtle',
                  )}
                >
                  {e.kind === 'text'
                    ? t('文字')
                    : e.score === undefined
                      ? t('未对位')
                      : e.score < PARTS_MIN_SCORE
                        ? t('要看 {s}', { s: e.score.toFixed(2) })
                        : e.score.toFixed(2)}
                </span>
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}
