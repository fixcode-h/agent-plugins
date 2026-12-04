/**
 * 用网页上的图片模型出图（不用 API）：两条路，选择框里的来源决定走哪条。
 * - browser：面板自带的浏览器扩展驱动用户选中的 Gemini 标签页（面板 server/bridge.ts）；
 * - provider：面板登记的网页生图提供方（面板 server/image-gen/providers.ts），例如 GPT 生图插件驱动 ChatGPT 网页。
 *   ChatGPT 以前也走面板自带的扩展，用户 2026-12-02 定统一走 GPT 生图插件，面板扩展只留 Gemini。
 * 三处出图（逐张、整张 sheet、概念图）都调这里，不各写一遍分支。
 */
import { browserGenerate, browserParallel } from './bridge.ts'
import { imageProvider } from './image-gen/providers.ts'
import type { ImageSource } from '../shared/design.ts'
import { t } from '../shared/i18n.ts'

export type WebSource = Extract<ImageSource, { kind: 'browser' | 'provider' }>

export const isWebSource = (s: ImageSource): s is WebSource => s.kind === 'browser' || s.kind === 'provider'

/** 图片记录里的来源：两条网页路线都记 browser（记录只区分 CLI、网页、本机） */
export const recordKind = (s: ImageSource): 'browser' | 'local' | 'cli' =>
  isWebSource(s) ? 'browser' : s.kind === 'local' ? 'local' : 'cli'

/**
 * 这个来源能不能带参考图：图片 CLI 和网页生图提供方（GPT 生图把参考图作为附件上传）能，
 * 面板自带扩展的 Gemini 标签页不能。以前只认图片 CLI，走 GPT 生图时原画、模板都没带上（2026-12-03）
 */
export const refersImages = (s: ImageSource) => s.kind === 'cli' || s.kind === 'provider'

/** 能不能几张同时出：旧版扩展只能一张张来，提供方自己说 */
export const webParallel = (s: WebSource) =>
  s.kind === 'browser' ? browserParallel() : !!imageProvider(s.id)?.parallel

/**
 * 这张图的用途：concept（整屏原画）、parts（部件图）、image（单张图标、按钮、图集）。
 * 提供方按它分流，例如 GPT 生图按插件设置把原画、部件图交给 ChatGPT 的 Dot 出（用户 2026-12-04）；不认识的提供方忽略
 */
export type ImagePurpose = 'concept' | 'parts' | 'image'

export function webGenerate(
  s: WebSource,
  o: {
    prompt: string
    count: number
    chroma: boolean
    concurrency: number
    /** 参考图的本机路径（确认的模板、要改的那张原画、模板里裁下的那块），提供方作为附件上传 */
    references?: string[]
    /** 谁在用：提供方按它区分对话归属、在自己的界面上显示 */
    owner: string
    /** 接着提供方的这个对话出（拆解图和原画留在同一个 ChatGPT 对话里）；提供方不支持时开新对话 */
    conversation?: string
    /** 这次用的对话：调用方记下来，下次接着 */
    onConversation?: (id: string) => void
    onProgress?: (text: string) => void
    onImage?: (img: Buffer) => void
    purpose: ImagePurpose
  },
  signal: AbortSignal,
): Promise<Buffer[]> {
  // 面板自带扩展的 Gemini 标签页不认用途，多出的字段它不读
  if (s.kind === 'browser') return browserGenerate({ tabId: s.tabId, ...o }, signal)
  const p = imageProvider(s.id)
  if (!p) return Promise.reject(new Error(t('图片来源「{id}」不可用：对应的插件没装或被关了', { id: s.id })))
  return p.generate({
    prompt: o.prompt,
    count: o.count,
    chroma: o.chroma,
    references: o.references?.length ? o.references : undefined,
    owner: o.owner,
    purpose: o.purpose,
    // 旧面板的提供方接口没有对话能力：不传，免得旧提供方收到不认识的字段
    ...(p.caps?.conversation ? { conversation: o.conversation, onConversation: o.onConversation } : {}),
    onProgress: o.onProgress,
    onImage: o.onImage,
    signal,
  })
}

/** 提供方能不能在原图上局部改（GPT 生图在原图所在的对话里改，没标的地方不动） */
export const webCanEdit = (s: ImageSource) => s.kind === 'provider' && !!imageProvider(s.id)?.caps?.edit

/** 在原图上局部改：只有提供方声明了 edit 能力才走这里（调用方先用 webCanEdit 判断） */
export function webEdit(
  s: WebSource,
  o: {
    image: string
    instruction: string
    regions: { x: number; y: number; note: string }[]
    owner: string
    conversation?: string
    onConversation?: (id: string) => void
    onProgress?: (text: string) => void
    onImage?: (img: Buffer) => void
    purpose: ImagePurpose
  },
  signal: AbortSignal,
): Promise<Buffer[]> {
  const p = s.kind === 'provider' ? imageProvider(s.id) : undefined
  if (!p?.edit || !p.caps?.edit) return Promise.reject(new Error(t('这个图片来源不支持在原图上改')))
  return p.edit({
    image: o.image,
    instruction: o.instruction,
    regions: o.regions.length ? o.regions : undefined,
    owner: o.owner,
    purpose: o.purpose,
    conversation: o.conversation,
    onConversation: o.onConversation,
    onProgress: o.onProgress,
    onImage: o.onImage,
    signal,
  })
}
