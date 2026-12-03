import type { CSSProperties } from 'react'
import { t } from '@shared/i18n'

/**
 * 白模的画法：控件不画画刷、不填颜色，只按类型画不同颜色的虚线框和斜线，文本照真实文字画。
 * 白模这一步看的是结构和位置，颜色会让人误以为是成品（用户 2026-12-03 定的样子）。
 * 新控件类型按它是什么归到下面某一类，没归的当布局容器。
 */
export type WireKind = 'layout' | 'background' | 'panel' | 'image' | 'button' | 'control' | 'list'

interface WireLook {
  /** 图例上的名字：用时再取，跟着界面语言 */
  label: () => string
  /** 虚线框颜色（不带透明度） */
  color: string
  /** 斜线的透明度（两位十六进制），不画斜线就不写 */
  stripe?: string
  /** 斜线方向：不同类型方向不同，嵌套的两层一眼分得开（用户 2026-12-03） */
  angle?: number
}

export const WIRE_KINDS: Record<WireKind, WireLook> = {
  layout: { label: () => t('布局容器'), color: '#94a3b8' },
  // 整屏的背景图：只画框不画线，不然上面的图片位和它是同一种线，叠上去就看不出来
  background: { label: () => t('背景图'), color: '#38bdf8' },
  panel: { label: () => t('面板'), color: '#a78bfa', stripe: '40', angle: 45 },
  image: { label: () => t('图片'), color: '#38bdf8', stripe: '55', angle: -45 },
  button: { label: () => t('按钮'), color: '#f59e0b', stripe: '66', angle: 90 },
  control: { label: () => t('输入 / 进度条 / 勾选'), color: '#34d399', stripe: '5a', angle: 0 },
  list: { label: () => t('列表 / 子控件'), color: '#f472b6', stripe: '40', angle: 45 },
}

const BY_TYPE: Record<string, WireKind> = {
  Border: 'panel',
  Image: 'image',
  Button: 'button',
  CheckBox: 'control',
  Slider: 'control',
  ProgressBar: 'control',
  EditableTextBox: 'control',
  EditableText: 'control',
  MultiLineEditableTextBox: 'control',
  ComboBoxString: 'control',
  SpinBox: 'control',
  ListView: 'list',
  TileView: 'list',
  TreeView: 'list',
  DynamicEntryBox: 'list',
  UserWidget: 'list',
}

/** 背景图按名字认（提示词里让 AI 用 Bg_ 前缀） */
const BACKGROUND = /^(bg|background|img_?b(ack)?g(round)?)(_|$)/i

/** 文本照真实的画，Spacer 只占位不画 */
const PLAIN = new Set(['TextBlock', 'RichTextBlock', 'Spacer'])

/** scale：画布的缩放。线宽和间距按屏幕像素算，缩小看时斜线不会挤成一片 */
export function wireStyle(type: string, scale = 1, name = ''): CSSProperties | undefined {
  if (PLAIN.has(type)) return undefined
  const kind = type === 'Image' && BACKGROUND.test(name) ? 'background' : (BY_TYPE[type] ?? 'layout')
  const look = WIRE_KINDS[kind]
  const c = look.color
  return {
    outline: `${1 / scale}px dashed ${c}c0`,
    outlineOffset: -1 / scale,
    // 有斜线的先铺一层画布底色再画自己的细线：盖住下面控件的线，叠在一起只看到最上面那层（两层线叠着会花）
    background: look.stripe
      ? `repeating-linear-gradient(${look.angle ?? 45}deg,${c}${look.stripe} 0 ${1 / scale}px,#0000 ${1 / scale}px ${8 / scale}px),linear-gradient(${c}0a,${c}0a),var(--canvas-board,#0e0e10)`
      : undefined,
  }
}

/** 画布角上的图例：颜色对应哪类控件 */
export function WireLegend({ className }: { className?: string }) {
  return (
    <div
      data-wire-legend
      className={`ud:flex ud:flex-wrap ud:items-center ud:gap-x-3 ud:gap-y-1 ud:rounded-md ud:bg-canvas-bar ud:px-2.5 ud:py-1 ud:text-caption ud:text-canvas-subtle ud:shadow-pop ${className ?? ''}`}
    >
      <span className="ud:text-canvas-fg">{t('白模')}</span>
      {(Object.keys(WIRE_KINDS) as WireKind[]).map((k) => (
        <span key={k} className="ud:inline-flex ud:items-center ud:gap-1">
          <i
            aria-hidden
            className="ud:inline-block ud:h-2.5 ud:w-3.5"
            style={wireStyle(SAMPLE[k], 1, k === 'background' ? 'Bg' : '')}
          />
          {WIRE_KINDS[k].label()}
        </span>
      ))}
    </div>
  )
}

const SAMPLE: Record<WireKind, string> = {
  layout: 'CanvasPanel',
  background: 'Image',
  panel: 'Border',
  image: 'Image',
  button: 'Button',
  control: 'ProgressBar',
  list: 'ListView',
}
