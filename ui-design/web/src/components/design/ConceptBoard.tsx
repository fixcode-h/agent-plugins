import { useLayoutEffect, useRef, useState } from 'react'
import { BadgeCheck, Check, ImagePlus, Loader2, Plus, Trash2, Undo2 } from 'lucide-react'
import { toast } from '@/lib/toast'
import {
  hasMask,
  maskBox,
  type Annotation,
  type AnnotationKind,
  type ConceptImage,
  type ConceptJob,
  type ConceptState,
} from '@shared/design'
import type { PartsManifest } from '@shared/parts/schema'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { t } from '@shared/i18n'
import { AnnotationLayer, AnnotationToolbar, isMarkTool, type Tool } from './Annotations'
import { PartsStrip, type PartsAction } from './PartsStrip'
import { readFile } from './ImagesPanel'

/**
 * 原画面板：占满左边的画布区域。上面是标注工具和操作，中间是正在看的那张（可以在上面标出要改的地方），
 * 下面按轮次列出所有候选。确认一张作为模板后，AI 照着它搭界面、出切图
 */
export function ConceptBoard({
  concept,
  url,
  marks,
  onMarks,
  onSelect,
  onApprove,
  onRemove,
  onUpload,
  onMore,
  moreCount,
  progress,
  busy,
  parts,
  fileUrl,
  onParts,
  activePart,
  onActivePart,
  redoing,
}: {
  concept: ConceptState
  /** 原画的图片地址 */
  url: (c: ConceptImage) => string
  /** 全部原画和部件图上的标注（target 是 concept:<id> 或 sheet:<部件图 id>） */
  marks: Annotation[]
  /** 换掉某张图上的标注（target 同上） */
  onMarks: (target: string, list: Annotation[]) => void
  onSelect: (id: string) => void
  /** 确认作为模板；空字符串是取消确认 */
  onApprove: (id: string) => void
  onRemove: (id: string) => void
  onUpload: (data: string) => void
  /** 缩略图条末尾的「再出几张」：照正在看的这张的描述再出一组 */
  onMore?: () => void
  moreCount: number
  /** 正在出原画的进度 */
  progress?: ConceptJob
  /** AI 正在处理：不能确认模板 */
  busy?: boolean
  /** 模板的部件图（确认模板后生图出零部件图和背景图，AI 照它搭白模） */
  parts?: PartsManifest
  /** 设计目录里文件的地址（部件图的 PNG） */
  fileUrl: (file: string) => string
  onParts: (a: PartsAction) => void
  /** 正在大图位置看的部件图 id（空是看模板）：模板下面的缩略图和右侧部件图页一起用，所以状态在页面上 */
  activePart: string
  onActivePart: (id: string) => void
  /** 正在按标注重出一张部件图 */
  redoing?: boolean
}) {
  const [tool, setTool] = useState<Tool>('select')
  const [kind, setKind] = useState<AnnotationKind>('change')
  const [active, setActive] = useState('')
  const [shown, setShown] = useState(true)
  const [brush, setBrush] = useState(48)
  const [erase, setErase] = useState(false)
  const img = useRef<HTMLImageElement>(null)
  const file = useRef<HTMLInputElement>(null)
  const [scale, setScale] = useState(0)
  const cur = concept.images.find((i) => i.id === concept.selected) ?? concept.images.at(-1)
  // 正在看的就是确认的模板：下面列它的部件图（只认这张模板拆出来的），点了在大图位置看那一张
  const isTemplate = !!cur && concept.approved === cur.id
  const tplParts = isTemplate && parts?.concept === cur.id ? parts : undefined
  const sheet = tplParts?.sheets.find((s) => s.id === activePart && s.file)
  // 大图上看的是部件图时标注挂在部件图上（按标注重出那一张，用户 2026-12-03）；否则挂在原画上
  const size = sheet ? { X: sheet.width || 1, Y: sheet.height || 1 } : { X: cur?.width || 1, Y: cur?.height || 1 }
  const target = sheet ? `sheet:${sheet.id}` : cur ? `concept:${cur.id}` : ''
  const widgetsOf = sheet ? sheet.id : (cur?.id ?? '')
  const mine = marks.filter((m) => m.target === target)
  // 一张原画只有一个蒙版：后续的涂抹和橡皮擦都并到这一条里，撤销就是去掉最后一笔
  const maskMark = mine.find((m) => m.shape === 'mask')
  const canUndoMask = !!maskMark && hasMask(maskMark)
  const undoMask = () => {
    if (!cur || !maskMark) return
    const strokes = maskMark.strokes.slice(0, -1)
    if (!strokes.some((s) => !s.erase)) {
      onMarks(
        target,
        mine.filter((m) => m.id !== maskMark.id),
      )
      setActive('')
      return
    }
    const b = maskBox(strokes)
    onMarks(
      target,
      mine.map((m) => (m.id === maskMark.id ? { ...m, strokes, points: [b.x, b.y, b.w, b.h] } : m)),
    )
  }
  useLayoutEffect(() => {
    const el = img.current
    if (!el) return
    const fit = () => setScale(el.clientWidth / size.X)
    fit()
    const ro = new ResizeObserver(fit)
    ro.observe(el)
    return () => ro.disconnect()
  }, [size.X, cur?.id, sheet?.id])
  // 还在出的几张：在列表最后放占位
  const pending = progress ? Math.max(0, progress.want - progress.got) : 0
  const rounds = [...new Set(concept.images.map((i) => i.round))]
  const approved = !!cur && concept.approved === cur.id

  return (
    <div
      data-concept-board
      className="ud:absolute ud:inset-0 ud:z-20 ud:flex ud:flex-col ud:bg-canvas ud:text-canvas-fg"
    >
      {/* 原画阶段没有「画板 / 数据」切换（阶段视图注册表），顶栏从最左边排 */}
      <div className="ud:flex ud:h-11 ud:shrink-0 ud:items-center ud:gap-2 ud:px-3 ud:text-footnote">
        <span className="ud:shrink-0 ud:font-medium ud:whitespace-nowrap ud:text-canvas-strong">{t('原画')}</span>
        {cur && (
          <span className="ud:min-w-0 ud:truncate ud:font-mono ud:text-canvas-subtle">
            {cur.id} · {cur.width}×{cur.height}
          </span>
        )}
        {concept.approved && (
          <span className="ud:inline-flex ud:items-center ud:gap-1 ud:rounded-md ud:bg-success/20 ud:px-1.5 ud:py-0.5 ud:text-caption ud:text-success">
            <BadgeCheck className="ud:h-3.5 ud:w-3.5" />
            {t('已确认模板：{id}', { id: concept.approved })}
          </span>
        )}
        <span className="ud:flex-1" />
        <input
          ref={file}
          type="file"
          accept="image/png,image/jpeg,image/webp"
          className="ud:hidden"
          onChange={async (e) => {
            const f = e.target.files?.[0]
            e.target.value = ''
            if (f) onUpload(await readFile(f))
          }}
        />
        <Button variant="on-canvas" size="sm" onClick={() => file.current?.click()} title={t('上传自己画的效果图')}>
          <ImagePlus className="ud:h-3.5 ud:w-3.5" />
          {t('上传')}
        </Button>
        {cur && (
          <Button
            variant="on-canvas"
            size="icon-sm"
            onClick={() => onRemove(cur.id)}
            aria-label={t('删除这张原画')}
            title={t('删除这张原画')}
          >
            <Trash2 className="ud:h-3.5 ud:w-3.5" />
          </Button>
        )}
        {cur &&
          (approved ? (
            <Button variant="on-canvas" size="sm" onClick={() => onApprove('')} disabled={busy}>
              <Undo2 className="ud:h-3.5 ud:w-3.5" />
              {t('取消模板')}
            </Button>
          ) : (
            <Button
              size="sm"
              onClick={() => {
                if (mine.length) toast(t('这张图上还有没发出去的标注，确认模板后标注会被清掉'))
                onApprove(cur.id)
              }}
              disabled={busy}
              title={t('确认用这张作为最终效果，AI 会照着它搭界面、出切图')}
            >
              <Check className="ud:h-3.5 ud:w-3.5" />
              {t('用这张做模板')}
            </Button>
          ))}
      </div>
      {cur && (
        <div className="ud:flex ud:shrink-0 ud:items-start ud:justify-center ud:px-3 ud:pb-2">
          <AnnotationToolbar
            // 部件图上不用蒙版（局部重绘只对原画）
            tools={
              sheet ? ['select', 'rect', 'arrow', 'pen', 'pin'] : ['select', 'rect', 'arrow', 'pen', 'pin', 'mask']
            }
            labels
            tool={tool}
            onTool={(x) => {
              setTool(x)
              if (isMarkTool(x)) setShown(true)
              if (x !== 'mask') setErase(false)
            }}
            kind={kind}
            onKind={(k) => {
              setKind(k)
              if (!isMarkTool(tool)) setTool('rect')
            }}
            count={mine.length}
            visible={shown}
            onToggleVisible={() => setShown((x) => !x)}
            onClear={() => {
              onMarks(target, [])
              setActive('')
            }}
            mask={{
              size: brush,
              erase,
              canUndo: canUndoMask,
              onSize: setBrush,
              onErase: setErase,
              onUndo: undoMask,
            }}
          />
        </div>
      )}
      {/* 图片按这块区域的实际大小缩放（container 查询单位）：以前按整个窗口高度减固定值算，
          动画面板、区块提示行一多图片下半截就被裁掉 */}
      <div className="ud:grid ud:min-h-0 ud:flex-1 ud:place-items-center ud:overflow-hidden ud:p-4 ud:[container-type:size]">
        {sheet || cur ? (
          // 看部件图时透明底用棋盘格衬着；部件图和原画一样能标注
          <div
            className={cn('ud:relative ud:max-h-full ud:max-w-full', sheet && 'ud:bg-canvas-checker ud:shadow-canvas')}
            data-sheet-view={sheet ? '' : undefined}
          >
            <img
              ref={img}
              src={sheet ? fileUrl(sheet.file) : url(cur!)}
              alt={sheet ? sheet.id : cur!.id}
              draggable={false}
              className={cn(
                'ud:block ud:max-h-[calc(100cqh-2rem)] ud:max-w-[calc(100cqw-2rem)] ud:object-contain',
                !sheet && 'ud:shadow-canvas',
              )}
            />
            {scale > 0 && (
              <AnnotationLayer
                size={size}
                scale={scale}
                tool={sheet && tool === 'mask' ? 'select' : tool}
                kind={kind}
                list={mine}
                visible={shown}
                active={active}
                brush={brush}
                erase={erase}
                onActive={setActive}
                onCreate={(a) => {
                  // 蒙版：并进同一张图上已有的蒙版，外框按所有涂抹笔画重算
                  if (a.shape === 'mask') {
                    const strokes = [...(maskMark?.strokes ?? []), ...a.strokes]
                    const b = maskBox(strokes)
                    const mark: Annotation = maskMark
                      ? { ...maskMark, strokes, points: [b.x, b.y, b.w, b.h] }
                      : {
                          ...a,
                          id: crypto.randomUUID(),
                          note: '',
                          target,
                          widgets: [widgetsOf],
                          strokes,
                          points: [b.x, b.y, b.w, b.h],
                        }
                    onMarks(target, maskMark ? mine.map((m) => (m.id === maskMark.id ? mark : m)) : [...mine, mark])
                    setActive(mark.id)
                    return
                  }
                  const mark: Annotation = {
                    ...a,
                    id: crypto.randomUUID(),
                    note: '',
                    target,
                    widgets: [widgetsOf],
                    strokes: [],
                  }
                  onMarks(target, [...mine, mark])
                  setActive(mark.id)
                }}
                onChange={(a) =>
                  onMarks(
                    target,
                    mine.map((x) => (x.id === a.id ? a : x)),
                  )
                }
                onRemove={(id) => {
                  onMarks(
                    target,
                    mine.filter((x) => x.id !== id),
                  )
                  setActive('')
                }}
              />
            )}
          </div>
        ) : (
          <div className="ud:flex ud:flex-col ud:items-center ud:gap-2 ud:text-footnote ud:text-canvas-subtle">
            <Loader2 className="ud:h-5 ud:w-5 ud:animate-spin" />
            {progress?.text ?? t('正在出原画…')}
          </div>
        )}
      </div>
      {/* 确认了模板：部件图的进度和缩略图，白模搭好时的确认按钮 */}
      {isTemplate && (
        <PartsStrip
          parts={tplParts}
          busy={redoing ? 'redo' : !!busy}
          fileUrl={fileUrl}
          activeSheet={activePart}
          onActiveSheet={onActivePart}
          onAction={onParts}
        />
      )}
      <p className="ud:px-3 ud:pb-1 ud:text-center ud:text-caption ud:text-canvas-subtle">
        {isTemplate
          ? ''
          : tool === 'mask'
            ? canUndoMask
              ? t('涂出要重绘的区域；在对话框勾选「只重绘蒙版区域」再发送，就是局部重绘')
              : t('用笔刷涂出要重绘的区域，涂错了用橡皮擦或撤销')
            : t('框选、打点标出要改的地方，在右边写意见；满意了点「用这张做模板」')}
      </p>
      <div className="ud:flex ud:shrink-0 ud:gap-3 ud:overflow-x-auto ud:bg-canvas-bar/60 ud:px-3 ud:py-2.5">
        {rounds.map((r) => (
          <div key={r} className="ud:flex ud:shrink-0 ud:flex-col ud:gap-1">
            <span className="ud:text-caption ud:text-canvas-subtle">{t('第 {n} 轮', { n: r })}</span>
            <div className="ud:flex ud:gap-1.5">
              {concept.images
                .filter((i) => i.round === r)
                .map((i) => (
                  <button
                    key={i.id}
                    onClick={() => onSelect(i.id)}
                    title={i.prompt || i.id}
                    aria-label={i.id}
                    aria-pressed={i.id === cur?.id}
                    className={cn(
                      'ud:relative ud:h-16 ud:shrink-0 ud:cursor-pointer ud:overflow-hidden ud:rounded-md ud:ring-canvas-subtle ud:hover:ring-1',
                      i.id === cur?.id && 'ud:ring-2 ud:ring-accent ud:hover:ring-accent',
                    )}
                    style={{ aspectRatio: `${i.width || 16} / ${i.height || 9}` }}
                  >
                    <img src={url(i)} alt="" className="ud:h-full ud:w-full ud:object-cover" draggable={false} />
                    {concept.approved === i.id && (
                      <BadgeCheck className="ud:absolute ud:top-1 ud:right-1 ud:h-4 ud:w-4 ud:rounded-full ud:bg-canvas/70 ud:text-success" />
                    )}
                    {marks.some((m) => m.target === `concept:${i.id}`) && (
                      <span className="ud:absolute ud:bottom-1 ud:left-1 ud:h-2 ud:w-2 ud:rounded-full ud:bg-warning" />
                    )}
                  </button>
                ))}
            </div>
          </div>
        ))}
        {onMore && !pending && !busy && (
          <div className="ud:flex ud:shrink-0 ud:flex-col ud:gap-1">
            <span className="ud:text-caption ud:text-canvas-subtle">&nbsp;</span>
            <button
              type="button"
              onClick={onMore}
              title={t('照正在看的这张的描述再出一组')}
              className="ud:flex ud:h-16 ud:w-28 ud:cursor-pointer ud:items-center ud:justify-center ud:gap-1 ud:rounded-md ud:border ud:border-dashed ud:border-canvas-line ud:text-footnote ud:text-canvas-subtle ud:hover:bg-canvas-hover ud:hover:text-canvas-fg"
            >
              <Plus className="ud:h-3.5 ud:w-3.5" />
              {t('再出 {n} 张', { n: moreCount })}
            </button>
          </div>
        )}
        {pending > 0 && (
          <div className="ud:flex ud:shrink-0 ud:flex-col ud:gap-1">
            <span className="ud:text-caption ud:text-canvas-subtle">{t('正在出')}</span>
            <div className="ud:flex ud:gap-1.5">
              {Array.from({ length: pending }, (_, k) => (
                <span
                  key={k}
                  className="ud:grid ud:h-16 ud:w-28 ud:place-items-center ud:rounded-md ud:bg-canvas-hover"
                  title={progress?.text}
                >
                  <Loader2 className="ud:h-4 ud:w-4 ud:animate-spin ud:text-canvas-subtle" />
                </span>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
