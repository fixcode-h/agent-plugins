import { t } from '../i18n.ts'
import { IMAGE_SLOT, WIDGETS, type WidgetType } from '../umg.ts'
import type { DataType, DataValue } from '../design-data.ts'

/**
 * 数据绑定注册表：每种控件哪些属性能跟着数据变、值怎么换成属性（用户 2026-12-03：标题、金币、头像、
 * 运行中换图的控件都要能填数据，在网页画板上看到实际效果）。
 *
 * 控件上写 Bind = { "<属性名>": "<字段 key>" }，渲染时按这里的 apply 把字段值写进属性；
 * 渲染、属性面板的「数据」分组、给 AI 的说明、检查都只认这张表，加控件或属性只加一项。
 * DataField（旧写法）等于绑这个控件的第一个属性。数据只给画板预览，导出时整组剔除。
 */
export interface BindTarget {
  /** 属性名，写在 Bind 的键里 */
  prop: string
  label: () => string
  /** 能接哪些类型的字段 */
  types: DataType[]
  /** 把值写进属性（props 是复制过的，可以直接改） */
  apply: (props: Record<string, any>, value: DataValue) => void
}

const str = (v: DataValue) => String(v)
const num = (v: DataValue) => Number(v) || 0
const bool = (v: DataValue) => v === true || v === 'true' || v === 1 || v === '1'

/** 按 a.b.c 写进去，中间缺的对象补上 */
function setIn(obj: Record<string, any>, path: string, value: unknown) {
  const keys = path.split('.')
  let cur = obj
  for (const k of keys.slice(0, -1)) {
    cur[k] = cur[k] && typeof cur[k] === 'object' ? { ...cur[k] } : {}
    cur = cur[k]
  }
  cur[keys[keys.length - 1]] = value
}

/** 换图：值是 "img:<id>"；空值表示这一格没东西，控件隐藏 */
function imageTarget(path: string, label: () => string, web = false): BindTarget {
  return {
    prop: path,
    label,
    types: ['image'],
    apply: (p, v) => {
      const s = str(v)
      if (!s) {
        p.Visibility = web ? 'hidden' : 'Hidden'
        return
      }
      if (web) return setIn(p, path, s)
      // 画刷：只换图，九宫格、着色这些保留；原来是纯色画刷时着色改回白色，不然图会被乘暗
      const keys = path.split('.')
      let prev: any = p
      for (const k of keys) prev = prev?.[k]
      const hadImage = typeof prev?.ResourceObject === 'string' && prev.ResourceObject.startsWith('img:')
      setIn(p, path, {
        ...(prev ?? {}),
        ...(hadImage ? {} : { TintColor: '#FFFFFFFF', DrawAs: prev?.DrawAs === 'NoDrawType' ? 'Image' : prev?.DrawAs }),
        ResourceObject: s,
      })
    },
  }
}

const text = (prop = 'Text'): BindTarget => ({
  prop,
  label: () => t('文字'),
  types: ['string', 'number'],
  apply: (p, v) => (p[prop] = str(v)),
})
const color = (prop: string, label: () => string): BindTarget => ({
  prop,
  label,
  types: ['color'],
  apply: (p, v) => {
    if (str(v)) p[prop] = str(v)
  },
})

/** 所有 UMG 控件都能绑的：显示 / 隐藏、不透明度 */
const COMMON: BindTarget[] = [
  {
    prop: 'Visibility',
    label: () => t('显示'),
    types: ['boolean'],
    apply: (p, v) => (p.Visibility = bool(v) ? 'Visible' : 'Collapsed'),
  },
  {
    prop: 'RenderOpacity',
    label: () => t('不透明度'),
    types: ['number'],
    apply: (p, v) => (p.RenderOpacity = Math.max(0, Math.min(1, num(v)))),
  },
]

const IMAGE_LABEL: Partial<Record<WidgetType, () => string>> = {
  Image: () => t('图片'),
  Border: () => t('背景图'),
  Button: () => t('按钮图（常态）'),
  Picture: () => t('图片'),
  Frame: () => t('背景图'),
  WebButton: () => t('背景图'),
}

/** 各控件自己的属性（排在前面：第一个就是 DataField 绑的那个） */
const OWN: Partial<Record<WidgetType, BindTarget[]>> = {
  TextBlock: [text(), color('ColorAndOpacity', () => t('文字颜色'))],
  Text: [text()],
  EditableTextBox: [text()],
  WebButton: [text()],
  Input: [text('Value')],
  ProgressBar: [
    {
      prop: 'Percent',
      label: () => t('进度'),
      types: ['number'],
      apply: (p, v) => (p.Percent = Math.max(0, Math.min(1, num(v)))),
    },
    color('FillColorAndOpacity', () => t('填充颜色')),
  ],
  CheckBox: [
    {
      prop: 'CheckedState',
      label: () => t('勾选'),
      types: ['boolean'],
      apply: (p, v) => (p.CheckedState = bool(v) ? 'Checked' : 'Unchecked'),
    },
  ],
  Button: [
    {
      prop: 'IsEnabled',
      label: () => t('可点'),
      types: ['boolean'],
      apply: (p, v) => (p.IsEnabled = bool(v)),
    },
  ],
  WidgetSwitcher: [
    {
      prop: 'ActiveWidgetIndex',
      label: () => t('显示第几页'),
      types: ['number'],
      apply: (p, v) => (p.ActiveWidgetIndex = Math.max(0, Math.round(num(v)))),
    },
  ],
}

const cache = new Map<WidgetType, BindTarget[]>()

/** 这种控件能绑的属性，按常用程度排：图片控件先是图，文字控件先是文字 */
export function bindTargets(type: WidgetType): BindTarget[] {
  const hit = cache.get(type)
  if (hit) return hit
  const web = WIDGETS[type]?.group === 'web'
  const img = IMAGE_SLOT[type]
  const imgTarget = img ? [imageTarget(img, IMAGE_LABEL[type] ?? (() => t('图片')), web)] : []
  const own = OWN[type] ?? []
  // 按钮的主属性是图（换皮），文字控件、进度条的主属性是自己的
  const list = type === 'Button' ? [...imgTarget, ...own] : [...own, ...imgTarget]
  const out = web ? list : [...list, ...COMMON]
  cache.set(type, out)
  return out
}

export const bindTarget = (type: WidgetType, prop: string) => bindTargets(type).find((b) => b.prop === prop)

/** 字段类型和属性对不上时说明原因（检查和属性面板用）；对得上返回空字符串 */
export function bindMismatch(type: WidgetType, prop: string, field: DataType | undefined) {
  const b = bindTarget(type, prop)
  if (!b)
    return `${type} 不能绑 ${prop}（能绑：${
      bindTargets(type)
        .map((x) => x.prop)
        .join('、') || '无'
    }）`
  if (field && !b.types.includes(field))
    return `${type}.${prop} 要 ${b.types.join(' / ')} 类型的字段，这个字段是 ${field}`
  return ''
}

/** 给 AI 的一行说明：每种常用控件能绑什么 */
export function bindBrief() {
  const types: WidgetType[] = ['TextBlock', 'Image', 'Border', 'Button', 'ProgressBar', 'CheckBox', 'WidgetSwitcher']
  return types
    .map(
      (ty) =>
        `${ty}: ${bindTargets(ty)
          .map((b) => `${b.prop}(${b.types.join('|')})`)
          .join(', ')}`,
    )
    .join('; ')
}
