/**
 * 面板外的接入方（终端里的 Claude Code、Codex……）：每个接入方一个凭据（key），在插件页「接入其他 Agent」里发，
 * 写进那个 Agent 的 MCP 配置，它每次连上都带着（用户 2026-12-06：先申请唯一 ID，好知道是谁发的、结果回给谁）。
 * key 管 ChatGPT 对话归属、任务结果、保存目录和显示名字；撤销后马上失效（外部入口每个请求都重新认人）。
 *
 * 记在插件数据目录的 clients.json：面板和独立主机（面板没开时跑的 standalone）读同一份，
 * 所以每次用前看一眼文件有没有被另一边改过，改了就重读。
 */
import { randomBytes } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'

export interface ClientRecord {
  key: string
  name: string
  /** 装进了哪些 CLI 的全局配置（面板的 CLI id）；手动接入的为空 */
  clis: string[]
  createdAt: number
  lastUsedAt?: number
}

/** 接入方在任务、对话归属里的 owner：和面板对话（taskId）、提供方（ui-design:…）分开 */
export const ownerOf = (key: string) => `ext:${key}`
export const isClientKey = (s: string) => /^gc_[a-z0-9]{16}$/.test(s)

export class ClientRegistry {
  private list: ClientRecord[] = []
  private mtime = -1
  private file: string
  private dirtyUse = false

  constructor(dataDir: string) {
    this.file = path.join(dataDir, 'clients.json')
    this.reload()
  }

  /** 另一边（面板 / 独立主机）改过文件就重读 */
  private reload() {
    let m = 0
    try {
      m = statSync(this.file).mtimeMs
    } catch {
      m = 0
    }
    if (m === this.mtime) return
    this.mtime = m
    try {
      const j = JSON.parse(readFileSync(this.file, 'utf8'))
      this.list = Array.isArray(j) ? j.filter((c) => c && isClientKey(String(c.key))) : []
    } catch {
      this.list = []
    }
  }

  private save() {
    try {
      mkdirSync(path.dirname(this.file), { recursive: true })
      const tmp = `${this.file}.${process.pid}.tmp`
      writeFileSync(tmp, JSON.stringify(this.list, null, 2), { mode: 0o600 })
      renameSync(tmp, this.file)
      this.mtime = statSync(this.file).mtimeMs
    } catch {
      // 写不进去时新接入方用不了，插件页会报错
    }
  }

  all(): ClientRecord[] {
    this.reload()
    return this.list.map((c) => ({ ...c }))
  }

  resolve(key: string): ClientRecord | undefined {
    if (!isClientKey(key)) return undefined
    this.reload()
    return this.list.find((c) => c.key === key)
  }

  issue(name: string, clis: string[] = []): ClientRecord {
    this.reload()
    const rec: ClientRecord = {
      key: 'gc_' + randomBytes(8).toString('hex'),
      name: name.trim().slice(0, 40) || '外部 Agent',
      clis,
      createdAt: Date.now(),
    }
    this.list.push(rec)
    this.save()
    return { ...rec }
  }

  update(key: string, patch: Partial<Pick<ClientRecord, 'name' | 'clis'>>) {
    this.reload()
    const c = this.list.find((x) => x.key === key)
    if (!c) return undefined
    if (patch.name !== undefined) c.name = patch.name.trim().slice(0, 40) || c.name
    if (patch.clis) c.clis = patch.clis
    this.save()
    return { ...c }
  }

  revoke(key: string) {
    this.reload()
    const c = this.list.find((x) => x.key === key)
    this.list = this.list.filter((x) => x.key !== key)
    this.save()
    return c
  }

  /** 记一下最近使用：只在内存里改，攒着由调用方定期 flush，免得每次调用都写盘 */
  touch(key: string) {
    const c = this.list.find((x) => x.key === key)
    if (!c) return
    c.lastUsedAt = Date.now()
    this.dirtyUse = true
  }

  flush() {
    if (!this.dirtyUse) return
    this.dirtyUse = false
    const used = new Map(this.list.map((c) => [c.key, c.lastUsedAt]))
    this.mtime = -1
    this.reload()
    for (const c of this.list) c.lastUsedAt = Math.max(c.lastUsedAt ?? 0, used.get(c.key) ?? 0) || undefined
    this.save()
  }
}
