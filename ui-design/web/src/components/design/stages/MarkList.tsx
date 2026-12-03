import type { ReactNode } from 'react'
import { Send, X } from 'lucide-react'
import { t } from '@shared/i18n'
import type { Annotation, AnnotationKind } from '@shared/design'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/input'

/**
 * 一张图上的标注清单：每条写意见，最后一个按钮按标注改这张。
 * 原画（按标注改这张原画）和部件图（按标注重出这张部件图）共用
 */

// 写成函数：界面语言切换后重新取译文
const KIND_LABEL: Record<AnnotationKind, () => string> = {
  change: () => t('修改'),
  add: () => t('添加'),
  remove: () => t('删除'),
  keep: () => t('保留'),
}
const SHAPE_LABEL: Record<Annotation['shape'], () => string> = {
  rect: () => t('框选'),
  arrow: () => t('箭头'),
  pen: () => t('画笔'),
  pin: () => t('打点'),
  mask: () => t('蒙版'),
}

export function MarkList({
  marks,
  onMarks,
  onSend,
  busy,
  empty,
  sendLabel,
  sendHint,
  icon,
}: {
  marks: Annotation[]
  onMarks: (list: Annotation[]) => void
  onSend: () => void
  busy: boolean
  /** 还没有标注时的说明 */
  empty: string
  sendLabel: string
  /** 按钮下面一行：点了会怎样 */
  sendHint?: string
  /** 按钮的图标，默认是发送 */
  icon?: ReactNode
}) {
  return (
    <section className="ud:flex ud:flex-col ud:gap-2 ud:px-3 ud:py-3" data-mark-list>
      <div className="ud:flex ud:items-center ud:justify-between">
        <h3 className="ud:text-footnote ud:font-medium ud:text-fg">{t('标注 {n}', { n: marks.length })}</h3>
        {marks.length > 0 && (
          <Button size="sm" variant="ghost" onClick={() => onMarks([])}>
            {t('清空')}
          </Button>
        )}
      </div>
      {!marks.length && <p className="ud:text-caption ud:text-subtle">{empty}</p>}
      {marks.map((m, i) => (
        <div key={m.id} className="ud:flex ud:flex-col ud:gap-1 ud:rounded-md ud:border ud:p-2">
          <div className="ud:flex ud:items-center ud:gap-1.5 ud:text-caption ud:text-subtle">
            <span
              className={cn(
                'ud:grid ud:h-4 ud:w-4 ud:shrink-0 ud:place-items-center ud:rounded-full ud:text-caption ud:text-on-accent',
                m.kind === 'remove'
                  ? 'ud:bg-mark-remove'
                  : m.kind === 'add'
                    ? 'ud:bg-mark-add'
                    : m.kind === 'keep'
                      ? 'ud:bg-mark-keep'
                      : 'ud:bg-mark-change',
              )}
            >
              {i + 1}
            </span>
            <span className="ud:flex-1">
              {KIND_LABEL[m.kind]()} · {SHAPE_LABEL[m.shape]()}
            </span>
            <button
              type="button"
              aria-label={t('删除这条标注')}
              onClick={() => onMarks(marks.filter((x) => x.id !== m.id))}
              className="ud:grid ud:h-5 ud:w-5 ud:cursor-pointer ud:place-items-center ud:rounded-sm ud:hover:bg-sel"
            >
              <X className="ud:h-3.5 ud:w-3.5" />
            </button>
          </div>
          <Textarea
            aria-label={t('标注 {n} 的意见', { n: i + 1 })}
            value={m.note}
            placeholder={t('这里要怎么改')}
            rows={2}
            onChange={(e) => onMarks(marks.map((x) => (x.id === m.id ? { ...x, note: e.target.value } : x)))}
            className="ud:min-h-0 ud:text-footnote"
          />
        </div>
      ))}
      {marks.length > 0 && (
        <>
          <Button onClick={onSend} disabled={busy}>
            {icon ?? <Send className="ud:h-3.5 ud:w-3.5" />}
            {sendLabel}
          </Button>
          {sendHint && <p className="ud:text-caption ud:text-subtle">{sendHint}</p>}
        </>
      )}
    </section>
  )
}
