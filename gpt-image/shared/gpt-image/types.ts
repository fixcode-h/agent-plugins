/**
 * GPT 生图插件前后端共用的形状：插件状态（插件页的状态面板）、生图任务（推送给对话里的生图卡片）、工具名。
 * 服务端在 server/gpt-image/，网页在 web/src/。
 */

/** 给 Agent 的三个工具（MCP 服务名 gpt-image） */
export const TOOL_GENERATE = 'gptimage_generate'
export const TOOL_EDIT = 'gptimage_edit'
export const TOOL_STATUS = 'gptimage_status'

/** 推给面板页面的事件：生图任务有变化（排队、开始、进度、结束） */
export const JOBS_EVENT = 'jobs'
/** 推给面板页面的事件：扩展连上、断开、版本变了 */
export const STATUS_EVENT = 'status'

/** 任务阶段：排队、准备、发送、生成、取图、完成 */
export type JobPhase = 'queued' | 'prepare' | 'send' | 'generate' | 'fetch' | 'done'

/** 一个生图任务（排队中或正在跑），对话里的卡片按 taskId 找自己的 */
export interface ImageJob {
  id: string
  /** 哪个面板对话发起的（面板外的接入方是 ext:<key>） */
  taskId: string
  /** 面板外的接入方：显示名 */
  client?: string
  /** 改图、生图的一句摘要 */
  summary: string
  edit: boolean
  state: 'queued' | 'running'
  queuedAt: number
  startedAt?: number
  /** 总进度 0–100，只增不减 */
  overall: number
  phase?: JobPhase
  /** 最近一条进度说明（例如「即将完成 83%」） */
  message?: string
  /** ChatGPT 页面上的百分比；页签在看别的对话时是上次看到的（stale） */
  percent?: number
  stale?: boolean
  /** 批量时是第几项 / 共几项 */
  item?: number
  items?: number
  conversationId?: string
}

export interface BrowserChoice {
  id: string
  name: string
}

/** 插件状态（GET status）：插件页的状态面板和对话卡片都用 */
export interface GptImageStatus {
  /** 本机服务在不在听端口；没听上时 error 是原因（端口被占） */
  listening: boolean
  port: number
  error?: string
  /** 扩展连上没有、版本 */
  connected: boolean
  extVersion?: string
  /** 插件带的扩展版本；和 extVersion 不一样时扩展会自己重新加载 */
  bundledVersion: string
  /** 扩展目录：浏览器「加载已解压的扩展程序」选它 */
  extensionDir: string
  browsers: BrowserChoice[]
  /** 扩展报上来的 ChatGPT 页签 */
  tabs: { id: number; title: string; url: string; active?: boolean; worker?: boolean }[]
  maxParallel: number
  running: number
  jobs: ImageJob[]
  /** 额度熔断：到什么时候、ChatGPT 的原话 */
  quota?: { until: number; text: string }
  /** 默认保存到哪（空表示对话目录下的 images/） */
  outDir: string
}

/** 工具返回的一张图（结果 JSON 里的 files） */
export interface ImageFile {
  path: string
  width?: number
  height?: number
  kb: number
}

/**
 * ChatGPT 回复里附带的非图片文件（例如「可编辑的 Blender 模型」.blend），存在图片旁边。
 * kind 按扩展名分：blend / 3d（glb、fbx、obj……）/ archive（zip）/ other
 */
export interface ModelFile {
  path: string
  /** ChatGPT 页面上显示的文件名 */
  name: string
  kind: 'blend' | '3d' | 'archive' | 'other'
  kb: number
}

/** 回复里能当成附件取回的文件扩展名（不含图片）：3D 模型和装它们的压缩包 */
export const ATTACHMENT_EXTS = [
  'blend',
  'glb',
  'gltf',
  'fbx',
  'obj',
  'stl',
  'usd',
  'usdz',
  'usda',
  'usdc',
  'ply',
  'dae',
  '3mf',
  'zip',
]

export function attachmentKind(name: string): ModelFile['kind'] {
  const ext = (name.split('.').pop() || '').toLowerCase()
  if (ext === 'blend') return 'blend'
  if (ext === 'zip') return 'archive'
  return ATTACHMENT_EXTS.includes(ext) ? '3d' : 'other'
}

/** 工具返回的结果对象（content 里的紧凑 JSON，也是 structuredContent） */
export interface ImageResult {
  ok: boolean
  files?: ImageFile[]
  /** 回复里附带的模型等文件（要了 blender_model 或 ChatGPT 自己附上的） */
  models?: ModelFile[]
  conversation?: string
  elapsedSec?: number
  notes?: string[]
  warnings?: string[]
  /** 批量时每项一行 */
  items?: { ok: boolean; files?: string[]; models?: string[]; error?: string; conversation?: string }[]
  error?: string
}

/** 从工具返回的原文里取结果对象：卡片用；不是 JSON（报错文字）时返回 undefined */
export function parseResult(output: string): ImageResult | undefined {
  const s = output.trim()
  if (!s.startsWith('{')) return undefined
  try {
    const v = JSON.parse(s) as ImageResult
    return v && typeof v === 'object' ? v : undefined
  } catch {
    return undefined
  }
}
