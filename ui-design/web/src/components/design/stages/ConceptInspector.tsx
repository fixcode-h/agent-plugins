import { useState } from 'react'
import { Copy, Send, X } from 'lucide-react'
import { toast } from '@/lib/toast'
import { t } from '@shared/i18n'
import type { Annotation, AnnotationKind, ConceptImage, ImageSource } from '@shared/design'
import type { PartsManifest } from '@shared/parts/schema'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Select, Textarea } from '@/components/ui/input'
import { TEXT_LANGS, TEXT_LANG_NAMES } from '@shared/concept/text-lang'
import { Segmented } from '@/components/ui/segmented'
import { TabBar, TabItem } from '@/components/ui/tab-bar'
import { SourceSelect } from '../DesignChat'
import { PartsList } from './PartsList'
import { ImageBgSwitch } from '../ImageBgSwitch'
import type { PartsAction } from '../PartsStrip'

/**
 * 原画阶段的右侧面板（阶段视图注册表里 concept 的 inspector）：
 * 「原画」页是生图设置、这张的描述、这张上的标注（直接在卡片里写意见，按标注改这张）；
 * 正在看的是确认的模板、已经出了部件图时多一个「部件图」页：零部件图和背景图按张列出，点一张在大图位置看。
 * 以前这些散在画布顶、画布底和对话输入框三处（用户 2026-12-03 说原画阶段太乱）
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

export function ConceptInspector({
  cur,
  kind,
  source,
  onSource,
  count,
  onCount,
  textLang,
  onTextLang,
  imageBg,
  onImageBg,
  marks,
  onMarks,
  onSendMarks,
  busy,
  parts,
  fileUrl,
  activePart,
  onActivePart,
  onParts,
}: {
  /** 正在看的原画 */
  cur?: ConceptImage
  kind: 'game' | 'web'
  source: ImageSource
  onSource: (s: ImageSource) => void
  /** 每轮出几张 */
  count: number
  onCount: (n: number) => void
  /** 图里文字的语言，空字符串是跟随面板界面语言 */
  textLang: string
  onTextLang: (v: string) => void
  /** 透明图的底色：alpha 直接要透明 PNG，green 画纯绿底再抠 */
  imageBg: 'alpha' | 'green'
  onImageBg: (v: 'alpha' | 'green') => void
  /** 这张原画上的标注 */
  marks: Annotation[]
  onMarks: (list: Annotation[]) => void
  onSendMarks: () => void
  busy: boolean
  /** 正在看的是模板、已经出了部件图时才有 */
  parts?: PartsManifest
  fileUrl: (file: string) => string
  activePart: string
  onActivePart: (id: string) => void
  onParts: (a: PartsAction) => void
}) {
  const [tab, setTab] = useState<'concept' | 'parts'>('concept')
  // 有部件图时默认看部件图；没了（换了模板）退回原画页
  const page = parts ? tab : 'concept'
  const [seenParts, setSeenParts] = useState(false)
  if (parts && !seenParts) {
    setSeenParts(true)
    setTab('parts')
  }
  if (!parts && seenParts) setSeenParts(false)
  return (
    <div className="ud:flex ud:min-h-0 ud:flex-1 ud:flex-col" data-concept-inspector>
      <TabBar label={t('原画面板')} className="ud:bg-card">
        <TabItem fill active={page === 'concept'} onSelect={() => setTab('concept')}>
          {t('原画')}
        </TabItem>
        {parts && (
          <TabItem fill active={page === 'parts'} onSelect={() => setTab('parts')}>
            {t('部件图 {n}', { n: parts.sheets.filter((x) => x.file).length })}
          </TabItem>
        )}
      </TabBar>
      {page === 'parts' && parts ? (
        <PartsList
          parts={parts}
          busy={busy}
          fileUrl={fileUrl}
          activeSheet={activePart}
          onActiveSheet={onActivePart}
          onAction={onParts}
        />
      ) : (
        <div className="ud:flex ud:min-h-0 ud:flex-1 ud:flex-col ud:overflow-y-auto">
          <section className="ud:flex ud:flex-col ud:gap-2 ud:border-b ud:px-3 ud:py-3">
            <h3 className="ud:text-footnote ud:font-medium ud:text-fg">{t('生图')}</h3>
            <div className="ud:flex ud:items-center ud:gap-2">
              <span className="ud:w-10 ud:shrink-0 ud:text-footnote ud:text-subtle">{t('来源')}</span>
              <div className="ud:min-w-0 ud:flex-1">
                <SourceSelect value={source} onChange={onSource} kind={kind} />
              </div>
            </div>
            <div className="ud:flex ud:items-center ud:gap-2">
              <span className="ud:w-10 ud:shrink-0 ud:text-footnote ud:text-subtle">{t('每轮')}</span>
              <Segmented
                size="sm"
                label={t('每轮出几张原画')}
                value={String(count)}
                onChange={(v) => onCount(Number(v))}
                options={['1', '2', '3', '4'].map((n) => ({ id: n, label: n }))}
              />
            </div>
            <div className="ud:flex ud:items-center ud:gap-2">
              <span className="ud:w-10 ud:shrink-0 ud:text-footnote ud:text-subtle">{t('底色')}</span>
              <ImageBgSwitch value={imageBg} onChange={onImageBg} />
            </div>
            <div className="ud:flex ud:items-center ud:gap-2">
              <span className="ud:w-10 ud:shrink-0 ud:text-footnote ud:text-subtle">{t('文字')}</span>
              <Select
                aria-label={t('图里文字的语言')}
                title={t('生成和修改原画时，图里的标题、按钮等文字用哪种语言')}
                value={textLang}
                onChange={(e) => onTextLang(e.target.value)}
                options={[
                  { value: '', label: t('跟随面板语言') },
                  ...TEXT_LANGS.map((l) => ({ value: l, label: TEXT_LANG_NAMES[l] })),
                ]}
                // 和上面「来源」同一种轻量样式
                className="ud:h-7 ud:w-auto ud:max-w-[200px] ud:min-w-16 ud:justify-start ud:rounded-md ud:border-transparent ud:bg-transparent ud:px-2 ud:text-footnote ud:text-muted ud:hover:bg-sel"
              />
            </div>
          </section>
          {cur && (
            <section className="ud:flex ud:flex-col ud:gap-1.5 ud:border-b ud:px-3 ud:py-3">
              <div className="ud:flex ud:items-center ud:justify-between">
                <h3 className="ud:text-footnote ud:font-medium ud:text-fg">{t('这张的描述')}</h3>
                {cur.prompt && (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() =>
                      void navigator.clipboard
                        .writeText(cur.prompt)
                        .then(() => toast.success(t('已复制')))
                        .catch(() => toast.error(t('复制失败')))
                    }
                  >
                    <Copy className="ud:h-3.5 ud:w-3.5" />
                    {t('复制')}
                  </Button>
                )}
              </div>
              <p className="ud:line-clamp-6 ud:font-mono ud:text-caption ud:break-words ud:whitespace-pre-wrap ud:text-muted">
                {cur.prompt || (cur.source === 'upload' ? t('上传的原画，没有描述') : t('没有记下描述'))}
              </p>
            </section>
          )}
          {cur && (
            <section className="ud:flex ud:flex-col ud:gap-2 ud:px-3 ud:py-3">
              <div className="ud:flex ud:items-center ud:justify-between">
                <h3 className="ud:text-footnote ud:font-medium ud:text-fg">{t('标注 {n}', { n: marks.length })}</h3>
                {marks.length > 0 && (
                  <Button size="sm" variant="ghost" onClick={() => onMarks([])}>
                    {t('清空')}
                  </Button>
                )}
              </div>
              {!marks.length && (
                <p className="ud:text-caption ud:text-subtle">
                  {t('用图上方的框选、箭头、打点标出要改的地方，在这里写意见，再点「按标注改这张」')}
                </p>
              )}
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
                  <Button onClick={onSendMarks} disabled={busy}>
                    <Send className="ud:h-3.5 ud:w-3.5" />
                    {t('按标注改这张（{n}）', { n: marks.length })}
                  </Button>
                  <p className="ud:text-caption ud:text-subtle">
                    {t('GPT 生图在这张图所在的对话里局部改，没标的地方不动；出来的是新的一张候选，原图保留')}
                  </p>
                </>
              )}
            </section>
          )}
        </div>
      )}
    </div>
  )
}
