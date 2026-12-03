import { Check, Loader2, RefreshCw } from 'lucide-react'
import { t } from '@shared/i18n'
import type { PartsManifest, PartsSheet } from '@shared/parts/schema'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'

/**
 * 部件图（五步流程的第二步，用户 2026-12-03 定）：确认模板后生图把原画拆成零部件图（透明底、不带字）和一张背景图，
 * AI 照它们搭白模，搭完停下等用户确认再生图。PartsStrip 是模板下面的一行：进度说明、确认白模 / 重出部件图按钮和部件图缩略图，
 * 点缩略图在大图位置看那一张（再点一次回到模板）
 */

export type PartsAction = 'confirm' | 'recut' | 'resheet'

/** 部件图的显示名：背景图、零部件图 n */
export function sheetLabel(s: PartsSheet, list: PartsSheet[]) {
  if (s.category === 'background') return t('背景图')
  const parts = list.filter((x) => x.category !== 'background')
  return parts.length > 1 ? t('零部件图 {n}', { n: parts.indexOf(s) + 1 }) : t('零部件图')
}

/** 状态说明：模板下面和右侧部件图页共用 */
/** busy 是 'redo'：正在按标注重出一张部件图 */
export function partsHint(parts: PartsManifest | undefined, busy: boolean | 'redo') {
  if (busy === 'redo') return t('正在按标注重出这张部件图，出好后换掉它')
  const status = parts?.status
  if (busy)
    return !parts
      ? t('AI 在看原画列部件清单，列好后生图同时出几张零部件图和背景图')
      : parts.source.sheets === 'live'
        ? t('生图在同时出部件图（零部件图 + 背景图），出好后 AI 照它搭白模')
        : status === 'confirmed'
          ? t('正在生图：每个图片位照部件图那一块重画')
          : t('AI 在照部件图搭白模，搭完会停下来等你看')
  if (!parts) return t('确认模板后 AI 先列部件清单，生图再照清单同时出几张零部件图（透明底、不带字）和一张背景图')
  if (status === 'review') return t('白模搭好了：在画布上看看、直接改或在对话里说，没问题点「白模好了，开始生图」')
  if (status === 'confirmed') return t('白模已确认，下一轮生图')
  if (status === 'built') return t('生图出完了，之后在对话里接着改')
  return t('部件图出好了：在对话里让 AI 照它搭白模')
}

/** 白模搭好、等用户确认时的按钮：白模视图的画布上和模板下面都有 */
export function ConfirmWhiteButton({ onAction }: { onAction: (a: PartsAction) => void }) {
  return (
    <Button size="sm" onClick={() => onAction('confirm')} data-confirm-white>
      <Check className="ud:h-3.5 ud:w-3.5" />
      {t('白模好了，开始生图')}
    </Button>
  )
}

export function PartsStrip({
  parts,
  busy,
  fileUrl,
  activeSheet,
  onActiveSheet,
  onAction,
  thumbs = true,
}: {
  parts?: PartsManifest
  /** 在出部件图、AI 在搭白模或生图 */
  busy: boolean | 'redo'
  fileUrl: (file: string) => string
  /** 正在大图位置看的部件图（空是看模板） */
  activeSheet: string
  onActiveSheet: (id: string) => void
  onAction: (a: PartsAction) => void
  /** 下面列部件图缩略图 */
  thumbs?: boolean
}) {
  const status = parts?.status
  const sheets = (parts?.sheets ?? []).filter((s) => s.file)
  return (
    <div className="ud:flex ud:shrink-0 ud:flex-col ud:gap-1.5 ud:px-3 ud:pb-1.5" data-parts-strip>
      <div className="ud:flex ud:flex-wrap ud:items-center ud:justify-center ud:gap-x-2 ud:gap-y-1">
        {busy && <Loader2 className="ud:h-3.5 ud:w-3.5 ud:animate-spin ud:text-canvas-subtle" />}
        <p className="ud:text-center ud:text-caption ud:text-canvas-subtle">{partsHint(parts, busy)}</p>
        {!busy && status === 'review' && <ConfirmWhiteButton onAction={onAction} />}
        {!busy && parts && status !== 'confirmed' && parts.source.sheets !== 'none' && (
          <Button
            size="sm"
            variant="on-canvas"
            onClick={() => onAction('resheet')}
            title={t('让生图重出部件图，出好后 AI 再照它改白模')}
          >
            <RefreshCw className="ud:h-3.5 ud:w-3.5" />
            {t('重出部件图')}
          </Button>
        )}
      </div>
      {thumbs && sheets.length > 0 && (
        <div className="ud:flex ud:justify-center ud:gap-1.5 ud:overflow-x-auto ud:pb-1">
          {sheets.map((s) => (
            <button
              key={s.id}
              type="button"
              onClick={() => onActiveSheet(s.id === activeSheet ? '' : s.id)}
              aria-pressed={s.id === activeSheet}
              title={`${sheetLabel(s, sheets)} · ${s.width}×${s.height}`}
              className={cn(
                'ud:flex ud:w-24 ud:shrink-0 ud:cursor-pointer ud:flex-col ud:items-center ud:gap-0.5 ud:rounded-md ud:p-1 ud:hover:bg-canvas-hover',
                s.id === activeSheet && 'ud:bg-canvas-sel',
              )}
            >
              <span className="ud:grid ud:h-14 ud:w-full ud:place-items-center ud:overflow-hidden ud:rounded ud:bg-canvas-checker">
                <img
                  src={fileUrl(s.file)}
                  alt=""
                  className="ud:max-h-14 ud:max-w-full ud:object-contain"
                  draggable={false}
                />
              </span>
              <span className="ud:w-full ud:truncate ud:text-caption ud:text-canvas-fg">{sheetLabel(s, sheets)}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
