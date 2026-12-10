/**
 * 用网页上的图片模型出图（不用 API）：只走面板登记的网页生图提供方（面板 server/image-gen/providers.ts），
 * 例如 GPT 生图插件驱动 ChatGPT / Gemini 网页。用户 2026-12-10 定生图只留这一个插件：
 * 本机 ComfyUI、图片 CLI（Codex）、面板自带扩展的 Gemini 标签页都去掉了。
 * 三处出图（逐张、整张 sheet、概念图）都调这里，不各写一遍分支。
 */
import { imageProvider } from './image-gen/providers.ts'
import type { ImageSource } from '../shared/design.ts'
import { t } from '../shared/i18n.ts'

export type WebSource = Extract<ImageSource, { kind: 'provider' }>

export const isWebSource = (s: ImageSource): s is WebSource => s.kind === 'provider'

/** 图片记录里的来源：旧记录里还有 local / cli，新出的一律记 browser */
export const recordKind = (_s: ImageSource): 'browser' => 'browser'

/** 这个来源能不能带参考图：提供方声明了 references 能力才带（GPT 生图把参考图作为附件上传） */
export const refersImages = (s: ImageSource) => s.kind === 'provider' && !!imageProvider(s.id)?.caps?.references

/** 能不能几张同时出：提供方自己说 */
export const webParallel = (s: WebSource) => !!imageProvider(s.id)?.parallel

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
  const p = imageProvider(s.id)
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

/** 没选图片来源（none）时出图直接报错：以前的 CLI / 本机分支都去掉了，调用处只剩这一条路 */
export function needWeb(s: ImageSource): WebSource {
  if (!isWebSource(s)) throw new Error(t('没选图片来源：在设计页的图片来源里选一个生图插件（例如 GPT 生图）'))
  return s
}

/** 同时出几张的上限：以前在设置「图片生成」里调，生图收进插件后固定成 3（提供方自己还会按对话池限流） */
export const IMAGE_CONCURRENCY = 3
