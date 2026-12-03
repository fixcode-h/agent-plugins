import { t } from '@shared/i18n'
import type { PartsManifest } from '@shared/parts/schema'
import { cn } from '@/lib/utils'
import { ConfirmWhiteButton, partsHint, sheetLabel, type PartsAction } from '../PartsStrip'

/**
 * 部件图页（原画面板的第二页）：零部件图和背景图按张列出，点一张在大图位置看（再点回到模板）。
 * 没出来的写原因（那部分照原画做）。白模搭好等确认时这里也有「白模好了，开始生图」
 */
export function PartsList({
  parts,
  busy,
  fileUrl,
  activeSheet,
  onActiveSheet,
  onAction,
}: {
  parts: PartsManifest
  busy: boolean
  fileUrl: (file: string) => string
  activeSheet: string
  onActiveSheet: (id: string) => void
  onAction: (a: PartsAction) => void
}) {
  const sheets = parts.sheets
  return (
    <div className="ud:flex ud:min-h-0 ud:flex-1 ud:flex-col">
      <div className="ud:flex ud:shrink-0 ud:flex-col ud:gap-2 ud:border-b ud:px-3 ud:py-2">
        <p className="ud:text-caption ud:text-subtle">{partsHint(parts, busy)}</p>
        {!busy && parts.status === 'review' && <ConfirmWhiteButton onAction={onAction} />}
      </div>
      <div className="ud:flex ud:min-h-0 ud:flex-1 ud:flex-col ud:gap-2 ud:overflow-y-auto ud:p-2" data-parts-list>
        {!sheets.length && (
          <p className="ud:px-1 ud:py-4 ud:text-center ud:text-caption ud:text-subtle">
            {parts.warnings[0] ?? t('这次没有部件图，白模和生图都照原画做')}
          </p>
        )}
        {sheets.map((s) => (
          <button
            key={s.id}
            type="button"
            disabled={!s.file}
            onClick={() => onActiveSheet(s.id === activeSheet ? '' : s.id)}
            aria-pressed={s.id === activeSheet}
            className={cn(
              'ud:flex ud:w-full ud:cursor-pointer ud:flex-col ud:gap-1 ud:rounded-md ud:border ud:p-1.5 ud:text-left ud:hover:bg-sel ud:disabled:cursor-default',
              s.id === activeSheet && 'ud:border-accent ud:bg-sel',
            )}
          >
            <span className="ud:flex ud:items-center ud:gap-1.5 ud:text-footnote ud:text-fg">
              <span className="ud:flex-1 ud:truncate">{sheetLabel(s, sheets)}</span>
              {s.file && (
                <span className="ud:text-caption ud:text-subtle ud:tabular-nums">
                  {s.width}×{s.height}
                  {s.category !== 'background' && s.blocks.length ? ` · ${t('{n} 块', { n: s.blocks.length })}` : ''}
                </span>
              )}
            </span>
            {s.file ? (
              <span className="ud:grid ud:place-items-center ud:overflow-hidden ud:rounded ud:bg-canvas-checker">
                <img
                  src={fileUrl(s.file)}
                  alt=""
                  className="ud:max-h-48 ud:max-w-full ud:object-contain"
                  draggable={false}
                />
              </span>
            ) : (
              <span className="ud:text-caption ud:text-danger">{t('没出来：{error}', { error: s.error ?? '' })}</span>
            )}
          </button>
        ))}
      </div>
    </div>
  )
}
