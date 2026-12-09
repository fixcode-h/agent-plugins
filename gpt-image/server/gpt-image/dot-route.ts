import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
/**
 * 哪些图交给 Dot（chatgpt.com/dots/… 里的聊天助手，例如「小美」）出（用户 2026-12-04）：
 * 插件设置里的总开关 dotMode：off（默认，都走普通 ChatGPT 对话）、all（全部走 Dot）、pick（按图的种类勾选）。
 * 种类由调用方说明：UI 设计按 purpose 传 concept（原画）/ parts（部件图、拆解图）/ 其他算 image；Agent 工具出的图算 agent。
 */
export type DotKind = 'concept' | 'parts' | 'image' | 'agent'

export const DOT_KINDS: { kind: DotKind; key: string; def: boolean }[] = [
  { kind: 'concept', key: 'dotConcept', def: true },
  { kind: 'parts', key: 'dotParts', def: true },
  { kind: 'image', key: 'dotImage', def: false },
  { kind: 'agent', key: 'dotAgent', def: false },
]

/** 调用方传的用途 → 种类：认不出的都算普通单张图 */
export function kindOfPurpose(purpose?: string): DotKind {
  const p = String(purpose || '').toLowerCase()
  if (p === 'concept') return 'concept'
  if (p === 'parts' || p === 'sheet' || p === 'sheets') return 'parts'
  if (p === 'agent') return 'agent'
  return 'image'
}

/** 这张图走不走 Dot：走就返回 Dot 链接 */
export function dotRoute(cfg: Record<string, unknown>, kind: DotKind): string | undefined {
  const url = String(cfg.dotUrl ?? '').trim()
  const mode = String(cfg.dotMode ?? 'off')
  if (mode === 'all') return url || 'missing'
  if (mode !== 'pick') return undefined
  const k = DOT_KINDS.find((x) => x.kind === kind)!
  const on = cfg[k.key] === undefined ? k.def : cfg[k.key] === true
  return on ? url || 'missing' : undefined
}

/**
 * 发给 Dot 的话前面加一句：Dot 是会聊天的助手，不说清楚它常常先给方案、反问，等人回复才画。
 * 提示词本身照旧（需求单或调用方拼好的描述）
 */
export const dotPrompt = (prompt: string) =>
  '请直接按下面的要求画图，画好后把图片发给我；不要先给方案、不要反问，也不用解释。\n\n' + prompt

/** 要 Blender 模型时发给 Dot 的开头：要的是文件，图可有可无 */
export const dotModelPrompt = (prompt: string) =>
  '请直接按下面的要求做，把做好的 Blender 模型文件（.blend）发给我，有图也一起发；不要先给方案、不要反问，也不用解释。\n\n' +
  prompt

/** Dot 链接只认 chatgpt.com 的 /dots/… 或 /g/…（自定义 GPT 也是同一套聊天页），别的地址扩展打不开 */
export function normDotUrl(raw: unknown): string | undefined {
  const s = String(raw ?? '').trim()
  if (!s) return undefined
  let u: URL
  try {
    u = new URL(s)
  } catch {
    return undefined
  }
  if (u.protocol !== 'https:' || !/(^|\.)chatgpt\.com$/.test(u.hostname) || !/^\/(dots|g)\//.test(u.pathname)) return undefined
  return u.toString()
}

/**
 * 最近一次 Agent 在参数里给的 Dot 链接（用户 2026-12-09：Dot 不强制依赖面板设置，别的 Agent 能用参数走 Dot）。
 * 记在插件数据目录的 dot-url.json：给过一次之后，没填设置也能接着用，面板外的独立主机也读这份。
 */
export class DotMemo {
  private file: string
  constructor(dataDir: string) {
    this.file = path.join(dataDir, 'dot-url.json')
  }
  get(): string | undefined {
    try {
      return normDotUrl(JSON.parse(readFileSync(this.file, 'utf8')).url)
    } catch {
      return undefined
    }
  }
  set(url: string) {
    if (url === this.get()) return
    try {
      mkdirSync(path.dirname(this.file), { recursive: true })
      writeFileSync(this.file, JSON.stringify({ url, at: Date.now() }))
    } catch {
      // 记不下只是下次还要再传，不影响这次出图
    }
  }
}

/**
 * Agent 工具这次走不走 Dot，走的话用哪个链接。
 * 顺序：blender_model 一律 Dot；via=chatgpt 不走；via=dot 或传了 dot_url 走；auto 按插件设置（面板的默认）。
 * 链接：参数 dot_url > 插件设置 > 上次参数给过的；都没有返回 'missing'
 */
export function agentDot(a: { via?: string; dot_url?: string; blender_model?: boolean }, cfg: Record<string, unknown>, memo?: DotMemo): string | undefined {
  const given = normDotUrl(a.dot_url)
  const url = given || normDotUrl(cfg.dotUrl) || memo?.get() || ''
  const forced = a.blender_model || a.via === 'dot' || (!!given && a.via !== 'chatgpt')
  const route = forced ? dotRoute({ ...cfg, dotUrl: url, dotMode: 'all' }, 'agent') : a.via === 'chatgpt' ? undefined : dotRoute({ ...cfg, dotUrl: url }, 'agent')
  if (route && route !== 'missing' && given) memo?.set(given)
  return route
}
