/**
 * 对话归属（照搬原版「每个 Agent 只在自己开的对话里发消息」）：原版按 MCP 进程认 Agent，搬进面板后按面板对话（taskId）认。
 * 每个面板对话第一次生图时在 ChatGPT 开新对话，之后默认沿用；只能指定自己开过的对话，不会往用户自己的或别的对话里发。
 * 记录存在插件数据目录的 conversations.json：面板重启、对话续接后还认得；超过 30 天没用的丢掉。
 * 面板没开时独立主机也读写这份（面板外的接入方 owner 是 ext:<key>），所以用前看一眼文件被另一边改过没有。
 */
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { BridgeError, convIdOf } from './host.ts'

export interface ChatConv {
  id: string
  label: string
  createdAt: number
  lastUsedAt: number
  jobs: number
}

interface OwnerState {
  current?: string
  list: ChatConv[]
}

const KEEP_MS = 30 * 24 * 3600_000
export const convUrl = (id: string) => `https://chatgpt.com/c/${id}`

export class ConvBook {
  private owners: Record<string, OwnerState> = {}
  private file: string

  private mtime = -1

  constructor(dataDir: string) {
    this.file = path.join(dataDir, 'conversations.json')
    this.reload()
  }

  private reload() {
    let m = 0
    try {
      m = statSync(this.file).mtimeMs
    } catch {
      m = 0
    }
    if (m === this.mtime) return
    this.mtime = m
    this.owners = {}
    try {
      const j = JSON.parse(readFileSync(this.file, 'utf8')) as Record<string, OwnerState>
      const now = Date.now()
      for (const [k, v] of Object.entries(j)) {
        const list = (v.list || []).filter((c) => c && c.id && now - (c.lastUsedAt || 0) < KEEP_MS)
        if (list.length)
          this.owners[k] = { current: list.some((c) => c.id === v.current) ? v.current : undefined, list }
      }
    } catch {
      // 还没有记录
    }
  }

  private save() {
    try {
      mkdirSync(path.dirname(this.file), { recursive: true })
      writeFileSync(this.file, JSON.stringify(this.owners))
      this.mtime = statSync(this.file).mtimeMs
    } catch {
      // 记不下只影响续接后沿用对话
    }
  }

  list(owner: string) {
    this.reload()
    const s = this.owners[owner]
    return { current: s?.current, list: s?.list ?? [] }
  }

  private describeMine(owner: string) {
    const { current, list } = this.list(owner)
    return list.map((c) => `${c.id}${c.id === current ? '（当前）' : ''}${c.label ? ' ' + c.label : ''}`).join('；')
  }

  /**
   * 这次发到哪个对话：指定的（必须是自己开过的）→ 要新对话 → 自己当前的对话 → 都没有就开新对话。
   * 改图要在原图所在的对话里，不能开新对话
   */
  resolve(owner: string, a: { conversation?: string; new_chat?: boolean }, forEdit = false) {
    if (a.conversation) {
      const s = String(a.conversation).trim()
      const id = convIdOf(s) || (/^[\w-]{8,}$/.test(s) ? s : undefined)
      if (!id) throw new BridgeError(`conversation 要写对话 id 或链接（https://chatgpt.com/c/<id>）：${s}`, 'bad-arg')
      if (!this.list(owner).list.some((c) => c.id === id))
        throw new BridgeError(
          `对话 ${id} 不是你（这个对话 / 这个接入方）开的，不能往里发消息。你开过的：${this.describeMine(owner) || '还没有'}。要另开对话传 new_chat: true`,
          'bad-arg',
        )
      return { conversationUrl: convUrl(id) }
    }
    if (a.new_chat) {
      if (forEdit)
        throw new BridgeError(
          '改对话里的图要在原图所在的对话里进行，不能开新对话（改本地图片用 image_path）',
          'bad-arg',
        )
      return { newChat: true as const }
    }
    const cur = this.list(owner).current
    if (cur) return { conversationUrl: convUrl(cur) }
    if (forEdit)
      throw new BridgeError(
        '这个对话还没有用 GPT 生过图，没有可改的图：先用 gptimage_generate 生成，或用 image_path 改本地图片',
        'bad-arg',
      )
    return { newChat: true as const }
  }

  /** 生图完成后记下这次用的对话，并设成之后默认沿用的 */
  remember(owner: string, r: { conversationId?: string; conversationUrl?: string }, label: string) {
    const id = r.conversationId || convIdOf(r.conversationUrl)
    if (!id) return undefined
    this.reload()
    const s = (this.owners[owner] ??= { list: [] })
    let c = s.list.find((x) => x.id === id)
    if (!c) {
      c = { id, label: String(label || '').slice(0, 40), createdAt: Date.now(), lastUsedAt: Date.now(), jobs: 0 }
      s.list.push(c)
      if (s.list.length > 50) s.list.shift()
    }
    c.lastUsedAt = Date.now()
    c.jobs++
    s.current = id
    this.save()
    return c
  }
}
