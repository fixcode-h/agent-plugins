import { createContext, useCallback, useContext, useEffect, useRef, useState, type ComponentType } from 'react'
import {
  AlertCircle,
  Brush,
  Check,
  ChevronDown,
  Loader2,
  Palette,
  Quote,
  ScanSearch,
  X,
  RefreshCw,
} from 'lucide-react'
import { toast } from '@/lib/toast'
import { DEFAULT_IMAGE_SOURCE } from '@shared/design'
import type {
  Annotation,
  DesignJob,
  DesignQuestion,
  ImageSource,
  SavedStyle,
  WidgetCitation,
} from '@shared/design'
import type {
  ConversationEmptyProps,
  ConversationKit,
  ConversationKitProps,
  ConversationSend,
} from '../../../../../sdk/web.ts'
import { uiDesignHost } from '@/plugin/host'
import type { Attachment } from '@shared/schema'
import { api } from '@/lib/api'
import { useScopedSetting } from '@/lib/useScopedSetting'
import { useNav } from '@/lib/data'
import { cn } from '@/lib/utils'
import { Select } from '@/components/ui/input'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuTrigger,
} from '@/components/ui/menu'
import { Button } from '@/components/ui/button'
import { IconButton } from '@/components/ui/icon-button'
import { AnnotationChips } from './Annotations'
import { DesignStarters } from './DesignStarters'
import { QuestionPanel } from '@/components/chat/QuestionPanel'
import { t } from '@shared/i18n'

/** 设计对话的 task.plugin（和服务端 DESIGN_MODE、清单 taskModes 一致） */
export const DESIGN_TASK = 'ui-design.design'

const NO_NAMES = new Set<string>()

/** 选择框里的值 ↔ 来源：provider:<id> 或 none */
export const sourceKey = (s: ImageSource) => (s.kind === 'provider' ? `provider:${s.id}` : s.kind)
/**
 * 选择框的值（也是页面按设计记住的值）换成来源。以前记过的图片 CLI（cli）、Gemini 标签页（browser:…）、
 * 本机 ComfyUI（local:…）2026-12-10 都删了：一律换成默认的 GPT 生图，免得打开旧设计时出图方式是空的
 */
export function parseSource(v: string | undefined): ImageSource {
  if (v?.startsWith('provider:') && v.length > 9) return { kind: 'provider', id: v.slice(9) }
  return v === 'none' ? { kind: 'none' } : DEFAULT_IMAGE_SOURCE
}

/** 面板登记的网页生图提供方（GPT 生图插件登记的 ChatGPT、Gemini 网页）：打开选择框所在的对话时取一次 */
function useImageProviders() {
  const [list, setList] = useState<Awaited<ReturnType<typeof api.imageProviders>>>([])
  useEffect(() => {
    let alive = true
    api
      .imageProviders()
      .then((l) => alive && setList(l))
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [])
  return list
}

/**
 * 生成图片的方式：GPT 生图插件提供的网页生图（ChatGPT、Gemini），或者先不生成。
 * 生图只用一个插件（用户 2026-12-10）；插件没装时列出默认那一项并提示去装，选了生成时报具体缺什么
 */
export function SourceSelect({ value, onChange }: { value: ImageSource; onChange: (s: ImageSource) => void; kind?: 'game' | 'web' }) {
  const { openSettings } = useNav()
  const providers = useImageProviders()
  const options = [
    // 没连上也列出来（标出原因），选了生成时报具体缺什么
    ...providers.map((p) => ({
      value: `provider:${p.id}`,
      label: p.ready ? p.name : t('{name}（{detail}）', { name: p.name, detail: p.detail }),
      group: t('网页生图'),
    })),
    // 选着的提供方没登记（插件没装、被关了）：照样留着这一项，免得被悄悄换掉
    ...(value.kind === 'provider' && !providers.some((p) => p.id === value.id)
      ? [{ value: sourceKey(value), label: t('{name}（没装 GPT 生图插件）', { name: value.id }), group: t('网页生图') }]
      : []),
    ...(providers.length ? [] : [{ value: 'install', label: t('安装 GPT 生图插件…'), group: t('网页生图') }]),
    { value: 'none', label: t('先不生成图片'), group: ' ' },
  ]
  const key = sourceKey(value)
  return (
    <Select
      aria-label={t('生成图片的方式')}
      value={key}
      onChange={(e) =>
        e.target.value === 'install' ? openSettings('plugins') : onChange(parseSource(e.target.value))
      }
      options={options}
      // 窄栏里限宽、超出省略（「GPT 生图（ChatGPT 网页）」太长），悬停看全名
      title={options.find((o) => o.value === key)?.label}
      className="ud:h-7 ud:w-auto ud:max-w-32 ud:min-w-16 ud:justify-start ud:rounded-md ud:border-transparent ud:bg-transparent ud:px-2 ud:text-footnote ud:text-muted ud:hover:bg-sel"
    />
  )
}

/**
 * 「先出原画」开关，和「提问」开关放在一起：打开时 AI 先画整屏的效果图给你挑，
 * 确认一张作为模板后才搭界面、出切图；关着时直接搭界面。
 * 右键设置一次出几张原画，和输入框旁边的「每张几版」是两个独立的数
 */
/**
 * 页面替用户发的一句话：send 是图上的「按标注改」（和输入框发送同一条路），
 * more 是原画的「再出几张」（text 是出那组图的描述），没有 kind 是固定的一句话（确认模板后开始搭界面）
 */
export interface DesignRequest {
  id: string
  text?: string
  kind?: 'send' | 'more'
}

function ConceptToggle({
  value,
  onChange,
  template,
  count,
  onCount,
}: {
  value: boolean
  onChange: (v: boolean) => void
  /** 已经确认了模板：AI 照着模板做，开关不起作用 */
  template: boolean
  /** 一次出几张原画 */
  count: number
  onCount: (n: number) => void
}) {
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <button
          type="button"
          onClick={() => onChange(!value)}
          aria-pressed={value}
          aria-label={t('先出原画')}
          title={
            template
              ? t('已经确认了原画模板，AI 照着模板搭界面（在原画里取消模板可以重新挑）')
              : value
                ? t('先画几张整屏原画给你挑，确认模板后再搭界面（点一下改成直接搭界面；右键设置一次出几张）')
                : t('直接搭界面（点一下改成先出原画；右键设置一次出几张）')
          }
          className={cn(
            'ud:inline-flex ud:h-7 ud:shrink-0 ud:cursor-pointer ud:items-center ud:gap-1 ud:rounded-md ud:px-1.5 ud:text-footnote ud:transition-colors',
            value && !template
              ? 'ud:bg-accent-soft ud:text-accent-text'
              : 'ud:text-subtle ud:hover:bg-sel ud:hover:text-fg',
          )}
        >
          <Brush className="ud:h-4 ud:w-4" />
          {t('原画')}
        </button>
      </ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuLabel>{t('一次出几张原画')}</ContextMenuLabel>
        {[1, 2, 3, 4].map((n) => (
          <ContextMenuItem
            key={n}
            role="menuitemradio"
            aria-checked={count === n}
            onSelect={() => onCount(n)}
            className="ud:justify-between"
          >
            {t('{n} 张', { n })}
            {count === n && <Check className="ud:h-3.5 ud:w-3.5" />}
          </ContextMenuItem>
        ))}
      </ContextMenuContent>
    </ContextMenu>
  )
}

/** 每个设计各自记住「先出原画」；没选过时新的空白游戏界面默认打开，已经搭好的界面默认关着 */
function useConceptFirst(designId: string, fallback: boolean) {
  // 新设计按 fallback（还没搭界面就默认开），不沿用别的设计上次的开关：以前读的是「上次在任意设计里点的值」，
  // 而且第一次打开就把当时的值记下，用户关过一次之后每个设计都默认关着（用户 2026-12-03）。
  // 换了键名（-v2），已有设计也按现在的规则重新算一次
  return useScopedSetting<boolean>(
    'design-concept-v2',
    designId,
    (raw) => (raw === null ? fallback : raw === '1'),
    (v) => (v ? '1' : '0'),
    () => fallback,
  )
}

/** 设计对话发一句话前交给页面（再交给服务端）的东西，见 DesignPage 的 send */
export interface DesignSendExtra {
  style?: string
  styleName?: string
  answers?: { question: string; answer: string }[]
  concept: boolean
  /** 「先出原画」时一次出几张，和每张图生成几版是两回事 */
  conceptCount?: number
  /** 这次一起发出去引用的控件 */
  refs?: WidgetCitation[]
  /** 原画「直接出图」：new 出新的一组，edit 在正在看的那张上改；不写就交给设计 AI */
  direct?: 'new' | 'edit'
  /** 「AI 分析」：只读检查当前设计 */
  mode?: 'analyze'
  /** 发的时候 AI 正在回复（插话） */
  working?: boolean
}

/** 页面处理完这句话：handled 是页面或插件自己接走了（直接出图、按蒙版重绘），text 是换掉要发的内容 */
export type DesignSendResult = { handled?: boolean; text?: string }

export interface DesignChatProps {
  job: DesignJob | null | undefined
  source: ImageSource
  onSource: (s: ImageSource) => void
  count: number
  onCount: (n: number) => void
  /** 出错时抛出（面板的输入框会提示「没发出去」，原文留着） */
  onSend: (text: string, attachments: Attachment[], extra: DesignSendExtra) => Promise<DesignSendResult>
  /** 对话开始或结束一轮：页面重新读一次设计（AI 改的过程、出图进度靠它开始轮询） */
  onReload: () => void
  /** 已经确认了原画模板：「先出原画」开关不再起作用，AI 照着模板做 */
  hasTemplate?: boolean
  /** 页面要替用户发的一句话（例如确认模板后让 AI 开始搭界面）：id 变了就发一次 */
  request?: DesignRequest
  /** 页面替用户发的话已经发出去了：页面清掉它，对话栏收起再打开（重新挂载）时不会再发一遍 */
  onRequestDone?: () => void
  /** 「先出原画」第一次打开时默认开着（新的、空白的游戏界面） */
  conceptDefault?: boolean
  /** 已经有原画：直接出图时是在正在看的那张上改，没有就出新的一组 */
  hasConcepts?: boolean
  /** 这个设计定了美术风格没有：没定时先交给设计 AI 问风格，不直接出图（用户 2026-12-03） */
  styled?: boolean
  /** 一次出几张原画（页面的原画面板也要改它，所以状态在页面上） */
  conceptCount: number
  onConceptCount: (n: number) => void
  /** AI 上一轮问的、还没回答的问题（ask_user）：输入框上方显示成选择面板 */
  questions?: DesignQuestion[]
  designId: string
  /** 游戏 UI 还是网页 UI */
  kind?: 'game' | 'web'
  /** 重新排队生成一张失败的图 */
  onRetry?: (imageId: string) => Promise<void>
  /** 效果图上还没发出去的标注，发送时一起带上 */
  annotations?: Annotation[]
  onRemoveAnnotation?: (id: string) => void
  /** 引用到对话里的控件：显示成可删除的引用条，随消息一起发出去 */
  cites?: WidgetCitation[]
  onRemoveCite?: (id: string) => void
  onClearCites?: () => void
  /** 标题行里放对话状态和操作按钮的位置：给了就不画对话自己那一行标题栏 */
  toolbarSlot?: HTMLElement | null
}

/** 输入框上的控件（面板对话的 ConversationKit）要用的：页面的状态，加上这一栏自己的开关 */
interface DesignConv extends DesignChatProps {
  taskId: string
  concept: boolean
  setConcept: (v: boolean) => void
  directPref: boolean
  setDirectPref: (v: boolean) => void
  styleRef: SavedStyle | null
  setStyleRef: (s: SavedStyle | null) => void
  /** 页面或按钮替用户发一句话：先交给页面（设置、标注），没被接走再发进对话 */
  sendText: (text: string, extra?: Partial<DesignSendExtra>) => Promise<void>
  dismissed: string
  setDismissed: (v: string) => void
}

const ConvCtx = createContext<DesignConv | null>(null)

/** 对话 id → 发消息前的处理：面板的 beforeSend 不在 React 树里，按对话 id 找到这一栏 */
const senders = new Map<string, (req: ConversationSend) => Promise<DesignSendResult>>()
/** 对话 id → 「+」里选了风格交给谁 */
const stylers = new Map<string, { kind: 'game' | 'web'; pick: (s: SavedStyle) => void }>()

/** 设计对话的输入框控件（面板插件接口 23）：在面板的对话输入框上加原画、出图方式、标注和风格 */
export const designConversationKit = (): ConversationKit => ({
  taskPlugin: DESIGN_TASK,
  Toolbar: DesignToolbar,
  Above: DesignAbove,
  Over: DesignOver,
  // 空对话的示例卡片（插件接口 24）：旧面板没有这个槽，不显示
  Empty: DesignEmpty,
  beforeSend: async (req) => senders.get(req.task.id)?.(req),
  placeholder: (task, working) => {
    const c = placeholders.get(task.id)
    return c?.(working)
  },
  // 切开关、加标注后灰字要变：面板订阅这里
  subscribe: (fn) => {
    hintListeners.add(fn)
    return () => void hintListeners.delete(fn)
  },
  styleAttach: (task) => {
    const s = stylers.get(task.id)
    return s && { kind: s.kind, pick: (st) => s.pick(st as SavedStyle) }
  },
})
const placeholders = new Map<string, (working: boolean) => string | undefined>()
const hintListeners = new Set<() => void>()
const hintChanged = () => hintListeners.forEach((fn) => fn())

/**
 * 设计的 AI 对话栏：就是面板的对话（插件接口 23，ADR 0096），模型、引用、附件、插话、停止都是面板的；
 * 这一栏只给输入框加设计的开关（原画、出图方式、每张几版），把标注、引用的控件、风格随消息交给服务端
 */
export function DesignChat(props: DesignChatProps) {
  const { designId, annotations = [], cites = [], source, hasTemplate, hasConcepts, styled = true } = props
  const [taskId, setTaskId] = useState('')
  const [error, setError] = useState('')
  useEffect(() => {
    let live = true
    setTaskId('')
    setError('')
    api
      .designTask(designId)
      .then((r) => live && setTaskId(r.taskId))
      .catch((e) => live && setError((e as Error).message))
    return () => {
      live = false
    }
  }, [designId])
  const [concept, setConcept] = useConceptFirst(designId, !!props.conceptDefault)
  // 原画阶段默认先交给设计 AI（用户 2026-12-03 改回：先问风格、写细描述再出图）；想快时切到「直出」
  const [directPref, setDirectPref] = useScopedSetting<boolean>(
    'design-concept-mode',
    designId,
    (raw) => raw === 'true',
    String,
  )
  // 从「+」里引入的风格：随下一条消息一起发出，设计就按它的整体风格做
  const [styleRef, setStyleRef] = useState<SavedStyle | null>(null)
  const [dismissed, setDismissed] = useState('')
  const conceptMarked = annotations.some((a) => a.target.startsWith('concept:'))
  // 还没选美术风格时第一轮总是先交给设计 AI：它先问风格，选好以后才按「直出」走
  const directOn = directPref && styled && source.kind !== 'none'
  // explicit：原画面板上点的「按标注改这张」「再出几张」，确认了模板也是在改原画候选（模板保留）
  const directMode = (fresh = false, explicit = false): 'new' | 'edit' | undefined =>
    (explicit || (!hasTemplate && (concept || conceptMarked))) && directOn
      ? fresh || !hasConcepts
        ? 'new'
        : 'edit'
      : undefined

  // 发消息前：设置、标注、引用、风格交给页面（页面再交给服务端），发出后清掉引用和风格
  const prepare = async (
    text: string,
    attachments: Attachment[],
    working: boolean,
    extra: Partial<DesignSendExtra> = {},
    fromBoard = false,
  ) => {
    const r = await props.onSend(text, attachments, {
      concept,
      refs: cites,
      conceptCount: props.conceptCount,
      working,
      // 附件、引用的控件、风格只有设计 AI 读得懂：带了这些就交给设计 AI
      direct: working || attachments.length || cites.length || styleRef ? undefined : directMode(false, fromBoard),
      ...(styleRef ? { style: styleRef.en, styleName: styleRef.name } : {}),
      ...extra,
    })
    setStyleRef(null)
    props.onClearCites?.()
    props.onReload()
    return r
  }
  const latest = useRef({ prepare, taskId })
  latest.current = { prepare, taskId }

  const sendText = async (text: string, extra: Partial<DesignSendExtra> = {}, fromBoard = false) => {
    const id = latest.current.taskId
    if (!id) return
    try {
      const r = await latest.current.prepare(text, [], false, extra, fromBoard)
      if (r.handled) return
      await api.sendMessage(id, r.text ?? text, [])
    } catch (e) {
      toast.error((e as Error).message)
    }
  }

  // 面板的 beforeSend、「+」里的风格、输入框的灰字按对话 id 找到这一栏
  useEffect(() => {
    if (!taskId) return
    senders.set(taskId, (req) => latest.current.prepare(req.text, req.attachments, req.working))
    stylers.set(taskId, { kind: props.kind ?? 'game', pick: (s) => setStyleRef(s) })
    return () => {
      senders.delete(taskId)
      stylers.delete(taskId)
    }
  }, [taskId, props.kind])
  useEffect(() => {
    if (!taskId) return
    placeholders.set(taskId, (working) =>
      working
        ? undefined
        : annotations.length && annotations.every((a) => a.target.startsWith('img:'))
          ? t('写修改意见，发送后按图上的标记重新生成图片')
          : annotations.length
            ? t('写一句说明，AI 按标注修改')
            : concept && !hasTemplate
              ? t('描述界面，AI 先出几张原画给你挑…')
              : t('描述界面，或者说要改哪里…（也可以在效果图上标注）'),
    )
    hintChanged()
    return () => {
      placeholders.delete(taskId)
      hintChanged()
    }
  }, [taskId, annotations, concept, hasTemplate])

  // 页面替用户发的话：kind 为 send 时是图上的「按标注改这张」，more 是原画的「再出几张」；否则是固定的一句话
  const request = props.request
  useEffect(() => {
    if (!request || !taskId) return
    if (request.kind === 'send') void sendText(request.text ?? t('按标注修改'), {}, true)
    else if (request.kind === 'more')
      void sendText(request.text ?? t('再出几张'), { concept: true, direct: directMode(true, true) })
    else void sendText(request.text ?? '')
    props.onRequestDone?.()
    // 每个请求只发一次（对话建好以后）
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [request?.id, taskId])

  const TaskView = uiDesignHost()?.ui.TaskView as
    | ComponentType<{ taskId: string; pane?: boolean; toolbarSlot?: HTMLElement | null }>
    | undefined
  if (error)
    return (
      <p className="ud:m-4 ud:rounded-lg ud:bg-danger/10 ud:px-3 ud:py-2 ud:text-footnote ud:text-danger">{error}</p>
    )
  if (!taskId || !TaskView)
    return (
      <div className="ud:grid ud:flex-1 ud:place-items-center">
        <Loader2 className="ud:h-4 ud:w-4 ud:animate-spin ud:text-subtle" />
      </div>
    )
  const value: DesignConv = {
    ...props,
    taskId,
    concept,
    setConcept,
    directPref,
    setDirectPref,
    styleRef,
    setStyleRef,
    sendText: (text, extra) => sendText(text, extra),
    dismissed,
    setDismissed,
  }
  return (
    <ConvCtx.Provider value={value}>
      <div className="ud:flex ud:min-h-0 ud:flex-1 ud:flex-col">
        <TaskView key={taskId} taskId={taskId} pane toolbarSlot={props.toolbarSlot} />
      </div>
    </ConvCtx.Provider>
  )
}

/** 输入框下面一行：原画开关、原画交给谁、只重绘蒙版、出图方式、每张几版、AI 分析 */
function DesignToolbar({ working }: ConversationKitProps) {
  const c = useContext(ConvCtx)
  const onReload = c?.onReload
  // 对话开始、结束一轮：页面重新读一次设计（AI 改的过程、出图进度靠它开始轮询）
  useEffect(() => {
    onReload?.()
    // 只跟着这一轮的开始和结束
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [working])
  if (!c) return null
  const { source, hasTemplate, annotations = [], styled = true } = c
  const conceptRound = c.concept && !hasTemplate
  const conceptMarked = annotations.some((a) => a.target.startsWith('concept:'))
  const busy = c.job?.status === 'running' && c.job.phase !== 'design'
  return (
    <>
      <ConceptToggle
        value={c.concept}
        onChange={c.setConcept}
        template={!!hasTemplate}
        count={c.conceptCount}
        onCount={c.onConceptCount}
      />
      {(conceptRound || conceptMarked) && !hasTemplate && source.kind !== 'none' && (
        <Select
          aria-label={t('原画交给谁')}
          title={
            !styled
              ? t('还没选美术风格：这一轮先交给 AI 问你要什么风格，选好以后再按这里的设置出图')
              : c.directPref
                ? t('你的话原样发给生图去出 / 改原画，最快；想让 AI 先帮你把风格、细节写清楚再出图时换成「AI 先写细」')
                : t('AI 先把你的话扩写成详细的出图描述，再去出原画；慢一些，适合想法还比较粗的时候')
          }
          value={c.directPref ? 'direct' : 'ai'}
          onChange={(e) => c.setDirectPref(e.target.value === 'direct')}
          options={[
            { value: 'direct', label: t('直出'), short: t('你的话原样去出图（快）') },
            { value: 'ai', label: t('AI'), short: t('AI 先写细描述再出图') },
          ]}
          className="ud:h-7 ud:w-auto ud:shrink-0 ud:justify-start ud:rounded-md ud:border-transparent ud:bg-transparent ud:px-2 ud:text-footnote ud:text-muted ud:hover:bg-sel"
        />
      )}
      <SourceSelect value={source} onChange={c.onSource} />
      {/* 出原画这一轮只出整屏原画（张数在「原画」的右键菜单里），「每张几版」用不上 */}
      {source.kind !== 'none' && !conceptRound && (
        <Select
          aria-label={t('每张图生成几版')}
          title={t('每张图生成几版')}
          value={String(c.count)}
          onChange={(e) => c.onCount(Number(e.target.value))}
          options={[1, 2, 3, 4].map((n) => ({
            value: String(n),
            label: t('{n} 版', { n }),
            short: t('每张 {n} 版', { n }),
          }))}
          className="ud:h-7 ud:w-auto ud:shrink-0 ud:justify-start ud:rounded-md ud:border-transparent ud:bg-transparent ud:px-2 ud:text-footnote ud:text-muted ud:hover:bg-sel"
        />
      )}
      <button
        type="button"
        disabled={working || busy}
        onClick={() => void c.sendText(t('分析当前设计'), { mode: 'analyze', concept: false })}
        aria-label={t('AI 分析')}
        title={
          working || busy ? t('等当前这一轮结束再分析') : t('AI 分析：检查当前的对话和设计是否合理，列出需要修改的地方')
        }
        className={cn(
          // 对话栏窄，只放图标（名字在悬停提示和读屏标签里），让发送键和这些开关排在同一行
          'ud:inline-flex ud:h-7 ud:w-7 ud:shrink-0 ud:cursor-pointer ud:items-center ud:justify-center ud:rounded-md ud:text-muted ud:transition-colors ud:hover:bg-sel ud:hover:text-fg',
          (working || busy) && 'ud:cursor-default ud:opacity-45 ud:hover:bg-transparent ud:hover:text-muted',
        )}
      >
        <ScanSearch className="ud:h-3.5 ud:w-3.5" />
      </button>
    </>
  )
}

/** 输入框外面正上方：出原画、部件图、生图的进度卡（用户 2026-12-03：放在输入框上方，不塞进输入框里） */
function DesignOver(_: ConversationKitProps) {
  const c = useContext(ConvCtx)
  const job = c?.job
  const showJob =
    job &&
    job.phase !== 'design' &&
    (job.status === 'running' || (job.phase === 'images' && job.images?.some((i) => i.status === 'failed')))
  if (!c || !showJob) return null
  return <JobProgress job={job} onRetry={job.phase === 'images' ? c.onRetry : undefined} />
}

/** 还没有消息时消息区的示例卡片：按这份设计是游戏还是网页列示例，点了只填进输入框 */
function DesignEmpty({ fill }: ConversationEmptyProps) {
  const c = useContext(ConvCtx)
  if (!c) return null
  return <DesignStarters kind={c.kind === 'web' ? 'web' : 'game'} fill={fill} />
}

/** 输入框上方：选的风格、标注、引用的控件，AI 问的问题（选风格的面板） */
function DesignAbove({ working }: ConversationKitProps) {
  const c = useContext(ConvCtx)
  if (!c) return null
  const { annotations = [], cites = [], styleRef } = c
  const qs = c.questions ?? []
  const qKey = qs.map((q) => q.text).join('|')
  const asking = !working && qs.length > 0 && c.dismissed !== qKey
  // 回答了 AI 问的问题：全部答案一起作为一条消息发出去；选了带 style 的选项（整体风格）先定到设计里
  const answer = (answers: string[], picked: number[][]) => {
    const style = qs.flatMap((q, i) => picked[i].map((k) => q.options[k]?.style ?? '')).find(Boolean)
    const text = qs.length === 1 ? answers[0] : qs.map((q, i) => `${q.text}：${answers[i]}`).join('\n')
    c.setDismissed(qKey)
    void c.sendText(text, {
      ...(style ? { style } : {}),
      answers: qs.map((q, i) => ({ question: q.text, answer: answers[i] ?? '' })),
    })
  }
  if (!asking && !styleRef && !annotations.length && !cites.length) return null
  return (
    <div className="ud:flex ud:flex-col ud:gap-1.5 ud:px-2.5 ud:pt-2.5 ud:pb-2">
      {asking && (
        <QuestionPanel
          questions={qs.map((q) => ({
            header: q.header,
            question: q.text,
            multiSelect: q.multiSelect,
            options: q.options.map((o) => ({ label: o.label, description: o.desc })),
          }))}
          onSubmit={answer}
          onSkip={() => c.setDismissed(qKey)}
          skipLabel={t('自己说')}
          // 这一轮已经结束了，没有要终止的：关闭就是这些问题不回答
          onClose={() => c.setDismissed(qKey)}
          closeLabel={t('不回答')}
        />
      )}
      {styleRef && (
        <span className="ud:inline-flex ud:w-fit ud:max-w-full ud:items-center ud:gap-1.5 ud:rounded-lg ud:bg-accent-soft ud:px-2 ud:py-1 ud:text-footnote ud:text-accent-text">
          <Palette className="ud:h-3.5 ud:w-3.5 ud:shrink-0" />
          <span className="ud:truncate" title={styleRef.en}>
            {t('风格：{name}', { name: styleRef.name })}
          </span>
          <button
            type="button"
            aria-label={t('不用这个风格')}
            onClick={() => c.setStyleRef(null)}
            className="ud:grid ud:h-4 ud:w-4 ud:shrink-0 ud:cursor-pointer ud:place-items-center ud:rounded-sm ud:hover:bg-accent/15"
          >
            <X className="ud:h-3 ud:w-3" />
          </button>
        </span>
      )}
      {annotations.length > 0 && <AnnotationChips list={annotations} onRemove={c.onRemoveAnnotation} />}
      {cites.length > 0 && <CitationChips list={cites} onRemove={c.onRemoveCite} />}
    </div>
  )
}

/** 引用的控件：输入框上方可删除的引用条，发出后显示在消息上 */
function CitationChips({
  list,
  onRemove,
  className,
}: {
  list: WidgetCitation[]
  onRemove?: (id: string) => void
  className?: string
}) {
  return (
    <span className={cn('ud:flex ud:flex-wrap ud:gap-1', className)}>
      {list.map((c) => (
        <span
          key={c.id}
          title={[
            c.path,
            c.target ? t('在子控件 {name} 里', { name: c.target }) : t('主界面'),
            c.image ? t('图片：{name}', { name: c.image }) : '',
            c.text ? t('文字：{text}', { text: c.text }) : '',
          ]
            .filter(Boolean)
            .join('\n')}
          className="ud:inline-flex ud:max-w-full ud:min-w-0 ud:items-center ud:gap-1 ud:rounded-md ud:bg-sel/70 ud:px-1.5 ud:py-0.5 ud:text-caption ud:text-muted"
        >
          <Quote className="ud:h-3 ud:w-3 ud:shrink-0 ud:text-accent-text" />
          <span className="ud:truncate ud:font-medium ud:text-fg">{c.name}</span>
          <span className="ud:shrink-0 ud:text-subtle">
            {c.type}
            {c.width || c.height ? ` · ${c.width}×${c.height}` : ''}
          </span>
          {onRemove && (
            <IconButton
              icon={X}
              size="2xs"
              label={t('从对话里去掉')}
              onClick={() => onRemove(c.id)}
              className="ud:h-4 ud:w-4"
            />
          )}
        </span>
      ))}
    </span>
  )
}

/** 固定在输入框上方的进度：设计时是一行状态，生成图片时是每张图的进度 */
/** 进度列表最多直接列几行，多了限高滚动 */
const MAX_JOB_ROWS = 5

function JobProgress({ job, onRetry }: { job: DesignJob; onRetry?: (imageId: string) => Promise<void> }) {
  const [, tick] = useState(0)
  const [open, setOpen] = useState(true)
  const [retrying, setRetrying] = useState('')
  const running = job.status === 'running'
  const failedN = (job.images ?? []).filter((i) => i.status === 'failed').length
  useEffect(() => {
    const timer = setInterval(() => tick((n) => n + 1), 1000)
    return () => clearInterval(timer)
  }, [])
  const sec = Math.round((Date.now() - job.startedAt) / 1000)
  // 部件图也按张列（零部件图几张 + 背景图），和生图同一套进度列表
  const items = job.phase === 'images' || job.phase === 'parts' ? (job.images ?? []) : []
  const detail = job.phase === 'concepts' || job.phase === 'parts' ? job.concepts?.text : undefined
  const done = items.filter((i) => i.status === 'done' || i.status === 'failed').length
  const want = items.reduce((n, i) => n + i.want, 0)
  const got = items.reduce((n, i) => n + Math.min(i.got, i.want), 0)
  const active = items.filter((i) => i.status === 'generating')
  // 列表限高滚动时，跟着正在出的那一行（只滚列表自己，不带动对话）
  const current = active[0]?.id ?? ''
  const followCurrent = useCallback(
    (el: HTMLUListElement | null) => {
      if (!el || !current || el.scrollHeight <= el.clientHeight) return
      const row = [...el.children].find((c) => (c as HTMLElement).dataset.item === current) as HTMLElement | undefined
      if (!row) return
      const top = row.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop
      if (top < el.scrollTop || top + row.offsetHeight > el.scrollTop + el.clientHeight)
        el.scrollTop = top - el.clientHeight + row.offsetHeight + 4
    },
    [current],
  )
  return (
    <div className="ud:mb-2 ud:flex ud:flex-col ud:gap-2 ud:rounded-xl ud:bg-card ud:shadow-card ud:px-3 ud:py-2.5 ud:text-footnote ud:shadow-card">
      <button
        onClick={() => setOpen(!open)}
        disabled={!items.length}
        aria-expanded={items.length ? open : undefined}
        className="ud:flex ud:cursor-pointer ud:items-center ud:gap-2 ud:font-medium ud:text-muted ud:disabled:cursor-default"
      >
        {running ? (
          <Loader2 className="ud:h-3.5 ud:w-3.5 ud:shrink-0 ud:animate-spin ud:text-accent-text" />
        ) : (
          <AlertCircle className="ud:h-3.5 ud:w-3.5 ud:shrink-0 ud:text-danger" />
        )}
        <span className="ud:min-w-0 ud:truncate">
          {!running
            ? t('有 {n} 张图片没有生成出来', { n: failedN })
            : job.phase === 'images'
              ? t('正在生成图片 {i}/{n}', { i: done, n: items.length })
              : job.phase === 'concepts'
                ? t('正在出原画 {i}/{n}', { i: job.concepts?.got ?? 0, n: job.concepts?.want ?? 0 })
                : job.phase === 'parts'
                  ? t('正在出部件图 {i}/{n}', { i: done, n: items.length || (job.concepts?.want ?? 0) })
                  : job.mode === 'analyze'
                    ? t('正在分析设计')
                    : t('正在设计')}
        </span>
        {running && (
          <span className="ud:ml-auto ud:shrink-0 ud:font-mono ud:text-caption ud:font-normal ud:text-subtle ud:tabular-nums">
            {sec}s
          </span>
        )}
        {items.length > 0 && (
          <ChevronDown
            className={cn(
              'ud:h-3.5 ud:w-3.5 ud:shrink-0 ud:text-subtle ud:transition-transform',
              !open && 'ud:-rotate-90',
            )}
          />
        )}
      </button>
      {items.length > 0 && (
        <div className="ud:h-1 ud:overflow-hidden ud:rounded-full ud:bg-sel">
          <div
            className="ud:h-full ud:rounded-full ud:bg-accent ud:transition-[width] ud:duration-500"
            style={{ width: `${want ? Math.max(4, (got / want) * 100) : 0}%` }}
          />
        </div>
      )}
      {/* 出原画、出部件图时生图那边报回来的进度（排队、生成中、取图），不用干等 */}
      {running && detail && !items.length && (
        <p className="ud:truncate ud:text-caption ud:text-subtle" title={detail}>
          {detail}
        </p>
      )}
      {open && items.length > 0 && (
        // 转圈的图标旋转时外框比自身大，挨着底边会撑出滚动条、一闪一闪：行数少时不滚动；
        // 超过 5 行（用户 2026-12-03）限高到 5 行滚动，留出上下余量，并滚到正在出的那一行
        <ul
          ref={followCurrent}
          className={cn(
            'ud:flex ud:flex-col ud:gap-1',
            items.length > MAX_JOB_ROWS && 'ud:max-h-[7.75rem] ud:overflow-x-hidden ud:overflow-y-auto ud:py-0.5',
          )}
        >
          {items.map((i) => (
            <li key={i.id} data-item={i.id} className="ud:flex ud:min-w-0 ud:items-center ud:gap-2 ud:text-footnote">
              {i.status === 'done' ? (
                <Check className="ud:h-3.5 ud:w-3.5 ud:shrink-0 ud:text-success" />
              ) : i.status === 'failed' ? (
                <AlertCircle className="ud:h-3.5 ud:w-3.5 ud:shrink-0 ud:text-danger" />
              ) : i.status === 'generating' ? (
                <Loader2 className="ud:h-3.5 ud:w-3.5 ud:shrink-0 ud:animate-spin ud:text-accent-text" />
              ) : (
                <span className="ud:grid ud:h-3.5 ud:w-3.5 ud:shrink-0 ud:place-items-center">
                  <span className="ud:h-1.5 ud:w-1.5 ud:rounded-full ud:bg-line-strong" />
                </span>
              )}
              <span
                className={cn('ud:shrink-0 ud:font-mono', i.status === 'waiting' ? 'ud:text-subtle' : 'ud:text-fg')}
              >
                {i.name}
              </span>
              <span
                className={cn(
                  'ud:min-w-0 ud:flex-1 ud:truncate',
                  i.status === 'failed' ? 'ud:text-danger' : 'ud:text-subtle',
                )}
                title={i.text}
              >
                {i.text ?? ''}
              </span>
              {i.want > 1 && (
                <span className="ud:shrink-0 ud:font-mono ud:text-caption ud:text-subtle ud:tabular-nums">
                  {i.got}/{i.want}
                </span>
              )}
              {i.status === 'failed' && onRetry && job.phase === 'images' && (
                <Button
                  variant="link"
                  disabled={!!retrying}
                  onClick={() => {
                    setRetrying(i.id)
                    void onRetry(i.id).finally(() => setRetrying(''))
                  }}
                  className="ud:shrink-0 ud:px-1.5 ud:text-caption"
                >
                  {retrying === i.id ? (
                    <Loader2 className="ud:h-3 ud:w-3 ud:animate-spin" />
                  ) : (
                    <RefreshCw className="ud:h-3 ud:w-3" />
                  )}
                  {t('重试')}
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {!open && active[0]?.text && <p className="ud:truncate ud:text-caption ud:text-subtle">{active[0].text}</p>}
    </div>
  )
}

/** 选的整体风格：排队的消息和发出去的消息上都显示，看得出风格跟着这条发了 */
function StyleTag({ name, title, className }: { name: string; title?: string; className?: string }) {
  return (
    <span
      title={title}
      className={cn(
        'ud:inline-flex ud:w-fit ud:max-w-full ud:shrink-0 ud:items-center ud:gap-1 ud:rounded-md ud:bg-accent-soft ud:px-1.5 ud:py-0.5 ud:text-caption ud:text-accent-text',
        className,
      )}
    >
      <Palette className="ud:h-3 ud:w-3 ud:shrink-0" />
      <span className="ud:truncate">{t('风格：{name}', { name })}</span>
    </span>
  )
}
