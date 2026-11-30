import { useState } from 'react'
import { Lightbox } from '@panel/web/src/components/ui/lightbox'
import { h, t } from '../../../host.ts'

/** 项目里的图片（Saved/GameTest 下）在页面上的地址：走 ext/file，带序号防缓存（「接受为新基线」后同一路径换了内容） */
export const fileUrl = (project: string, rel: string, v = 0) =>
  h().api.url(`/p/${encodeURIComponent(project)}/ext/file?path=${encodeURIComponent(rel)}${v ? `&v=${v}` : ''}`)

export const pct = (r: unknown) => (typeof r === 'number' ? `${(r * 100).toFixed(r < 0.1 ? 1 : 0)}%` : '–')

export interface ShotImage {
  label: string
  src?: string
  /** 标题后面的小字（「2 处不同」） */
  note?: string
  danger?: boolean
}

/**
 * 基线 / 这次 / 差异 三张图排一行（效果图 4 左边）：点开看大图（共用 Lightbox，左右键切换）。
 * 没有的那张画一个虚线框写原因，不让三列错位
 */
export function ShotTriplet({ images, size = 'md' }: { images: ShotImage[]; size?: 'sm' | 'md' }) {
  const { cn } = h()
  const [open, setOpen] = useState<number>()
  const real = images.filter((x) => x.src)
  return (
    <>
      <div
        className={cn('ue:grid ue:gap-1.5', size === 'sm' ? 'ue:max-w-96' : '')}
        style={{ gridTemplateColumns: `repeat(${images.length}, minmax(0, 1fr))` }}
      >
        {images.map((im) => (
          <div key={im.label} className="ue:flex ue:min-w-0 ue:flex-col ue:gap-1">
            <span className="ue:flex ue:min-w-0 ue:items-baseline ue:gap-1 ue:text-caption ue:text-subtle">
              <span className="ue:truncate">{im.label}</span>
              {im.note && (
                <span className={cn('ue:truncate', im.danger ? 'ue:text-danger' : 'ue:text-muted')}>{im.note}</span>
              )}
            </span>
            {im.src ? (
              <button
                type="button"
                className="ue:block ue:aspect-video ue:overflow-hidden ue:rounded-md ue:border ue:border-line ue:bg-hover ue:hover:border-accent"
                title={t('看大图')}
                onClick={() => setOpen(real.indexOf(im))}
              >
                <img src={im.src} alt={im.label} className="ue:h-full ue:w-full ue:object-contain" />
              </button>
            ) : (
              <div className="ue:flex ue:aspect-video ue:items-center ue:justify-center ue:rounded-md ue:border ue:border-dashed ue:border-line ue:px-1 ue:text-center ue:text-caption ue:text-subtle">
                {im.note ?? t('没有')}
              </div>
            )}
          </div>
        ))}
      </div>
      <Lightbox
        images={real.map((x) => ({ src: x.src!, name: x.label }))}
        index={open}
        onClose={() => setOpen(undefined)}
      />
    </>
  )
}
