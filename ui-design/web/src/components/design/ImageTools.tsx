import { useEffect, useState } from 'react'
import { Crop, Loader2, Maximize2, Scaling } from 'lucide-react'
import type { DesignImage } from '@shared/design'
import { IMAGE_TOOL_MAX, type ImageProcessOp } from '@shared/image-tools/schema'
import { Button } from '@/components/ui/button'
import { Segmented } from '@/components/ui/segmented'
import { Switch } from '@/components/ui/switch'
import { t } from '@shared/i18n'
import { FieldRow, NumInput } from './fields'

type Tool = ImageProcessOp['kind']

/** 高清化不填锐化时服务端按倍数取的强度（server/image-tools/process.ts 的 upscaleImage），页面显示同一个数 */
const autoSharpen = (scale: number) => Math.round(Math.min(0.6, 0.25 * Math.log2(scale) + 0.1) * 100) / 100

/**
 * 图片资源下面的本地处理：缩放到指定大小、高清化、裁掉多余的透明边。
 * 不走 AI、马上出结果，存成这张图的新一版（上面「每一版」里点旧的就换回去），所以不另做撤销
 */
export function ImageTools({
  image,
  disabled,
  onProcess,
}: {
  image: DesignImage
  /** 正在生成这张图时不能处理（服务端也会拒绝） */
  disabled?: boolean
  onProcess: (op: ImageProcessOp) => Promise<void>
}) {
  const v = image.variants[Math.min(Math.max(0, image.selected), image.variants.length - 1)]
  // 处理的是当前这一版的实际像素，不是界面尺寸
  const cur = { w: v?.width || image.width, h: v?.height || image.height }
  const [tool, setTool] = useState<Tool>('resize')
  const [size, setSize] = useState(cur)
  const [lock, setLock] = useState(true)
  const [scale, setScale] = useState<2 | 3 | 4>(2)
  const [sharpen, setSharpen] = useState<number | undefined>(undefined)
  const [threshold, setThreshold] = useState(8)
  const [padding, setPadding] = useState(0)
  const [running, setRunning] = useState(false)
  // 处理完选中的是新的一版、尺寸变了：目标尺寸跟着回到当前尺寸，不留着上一次填的数
  useEffect(() => setSize({ w: cur.w, h: cur.h }), [cur.w, cur.h])
  const clampSide = (n: number) => Math.max(1, Math.min(IMAGE_TOOL_MAX, Math.round(n)))
  const setW = (w: number) => setSize({ w, h: lock ? clampSide((w * cur.h) / cur.w) : size.h })
  const setH = (h: number) => setSize({ h, w: lock ? clampSide((h * cur.w) / cur.h) : size.w })
  const up = { w: cur.w * scale, h: cur.h * scale }
  const tooBig = tool === 'upscale' && (up.w > IMAGE_TOOL_MAX || up.h > IMAGE_TOOL_MAX)
  const same = tool === 'resize' && size.w === cur.w && size.h === cur.h
  const op = (): ImageProcessOp =>
    tool === 'resize'
      ? { kind: 'resize', width: size.w, height: size.h }
      : tool === 'upscale'
        ? { kind: 'upscale', scale, ...(sharpen !== undefined ? { sharpen } : {}) }
        : { kind: 'trim', threshold, padding }
  const apply = async () => {
    setRunning(true)
    try {
      await onProcess(op())
    } finally {
      setRunning(false)
    }
  }
  return (
    <div className="ud:border-t ud:pt-2 ud:pb-3">
      <div className="ud:flex ud:items-center ud:gap-2 ud:px-3 ud:pb-1.5">
        <span className="ud:text-footnote ud:font-medium">{t('图片处理')}</span>
        <span className="ud:font-mono ud:text-caption ud:text-subtle">{t('当前 {w}×{h}', { w: cur.w, h: cur.h })}</span>
      </div>
      <div className="ud:px-3 ud:pb-1">
        <Segmented
          size="sm"
          fill
          label={t('图片处理')}
          value={tool}
          onChange={setTool}
          options={[
            { id: 'resize', label: t('缩放'), icon: Scaling },
            { id: 'upscale', label: t('高清化'), icon: Maximize2 },
            { id: 'trim', label: t('裁透明边'), icon: Crop },
          ]}
        />
      </div>
      {tool === 'resize' && (
        <>
          <FieldRow label={t('目标尺寸')}>
            <NumInput
              label={t('目标宽度')}
              prefix="W"
              min={1}
              max={IMAGE_TOOL_MAX}
              value={size.w}
              onChange={(w) => setW(clampSide(w))}
            />
            <NumInput
              label={t('目标高度')}
              prefix="H"
              min={1}
              max={IMAGE_TOOL_MAX}
              value={size.h}
              onChange={(h) => setH(clampSide(h))}
            />
          </FieldRow>
          <FieldRow label={t('锁定比例')}>
            <Switch
              aria-label={t('锁定比例')}
              checked={lock}
              onCheckedChange={(x) => {
                setLock(x)
                // 重新锁上时按宽度把高度对回原图比例，避免锁着一个已经变形的比例
                if (x) setSize({ w: size.w, h: clampSide((size.w * cur.h) / cur.w) })
              }}
            />
          </FieldRow>
        </>
      )}
      {tool === 'upscale' && (
        <>
          <FieldRow label={t('倍数')}>
            <Segmented
              size="sm"
              label={t('倍数')}
              value={String(scale) as '2' | '3' | '4'}
              onChange={(x) => setScale(Number(x) as 2 | 3 | 4)}
              options={[
                { id: '2', label: '2×' },
                { id: '3', label: '3×' },
                { id: '4', label: '4×' },
              ]}
            />
          </FieldRow>
          <FieldRow label={t('锐化')} title={t('0 是不锐化；太强会出白边和噪点')}>
            <NumInput
              label={t('锐化')}
              min={0}
              max={1}
              step={0.05}
              value={sharpen ?? autoSharpen(scale)}
              onChange={setSharpen}
            />
          </FieldRow>
        </>
      )}
      {tool === 'trim' && (
        <>
          <FieldRow
            label={t('透明阈值')}
            title={t('不透明度（0~254）高于它的像素算内容，调高能连带裁掉很淡的阴影和杂点')}
          >
            <NumInput label={t('透明阈值')} min={0} max={254} value={threshold} onChange={setThreshold} />
          </FieldRow>
          <FieldRow label={t('留边（像素）')}>
            <NumInput label={t('留边（像素）')} min={0} max={256} value={padding} onChange={setPadding} />
          </FieldRow>
        </>
      )}
      <p className="ud:px-3 ud:pt-1 ud:text-caption ud:leading-relaxed ud:text-subtle">
        {tool === 'resize'
          ? t('高质量插值（Lanczos），放大缩小都行；界面尺寸跟着改成目标尺寸。')
          : tool === 'upscale'
            ? tooBig
              ? t('放大后是 {w}×{h}，超过了 {max} 像素的上限', { w: up.w, h: up.h, max: IMAGE_TOOL_MAX })
              : t('本地放大到 {w}×{h} 并适度锐化，界面尺寸不变。想要真正补出细节，用上面的重新生成。', up)
            : t('按透明度找出内容的外框，裁掉四周多余的透明边；界面尺寸按裁掉的比例缩。')}
      </p>
      <div className="ud:flex ud:items-center ud:gap-2 ud:px-3 ud:pt-2">
        <Button
          size="sm"
          variant="secondary"
          onClick={() => void apply()}
          disabled={disabled || running || tooBig || same}
        >
          {running && <Loader2 className="ud:h-3.5 ud:w-3.5 ud:animate-spin" />}
          {t('应用')}
        </Button>
        <span className="ud:text-caption ud:text-subtle">{t('结果存成新的一版，点上面的旧版就能换回去')}</span>
      </div>
    </div>
  )
}
