/**
 * 提供方（UI 设计这类插件出图）的 ChatGPT 对话池：同一个调用方（owner，如 `ui-design:<设计 id>`）的图复用它开过的对话，
 * 不再每张图都开一个新对话。以前没给 conversation 就开新对话，一个设计出十几张图，ChatGPT 侧栏里就多十几个对话，
 * 用户看着像并发上限没生效（用户 2026-12-03）。
 * 一个对话同一时间只能生成一张（ChatGPT 生成中不能再发消息），所以每个调用方最多同时用「并发上限」个对话：
 * 有空闲的就用空闲的；都在忙且没到上限才开新对话；到了上限就等一个空出来。
 */
interface Slot {
  /** 对话 id；新对话还没出结果时为空 */
  id?: string
  busy: boolean
}

export interface Lease {
  /** 接着这个对话出；为空表示开新对话 */
  conversation?: string
  /** 用完交回：给了 id 就记下（新对话出了结果才知道 id），failed 时丢掉这个对话（可能被删了或坏了） */
  release: (id?: string, failed?: boolean) => void
}

export class ConvPool {
  private pools = new Map<string, Slot[]>()
  private waiters = new Map<string, (() => void)[]>()

  constructor(private max: () => number) {}

  async acquire(owner: string, signal?: AbortSignal): Promise<Lease> {
    for (;;) {
      if (signal?.aborted) throw new Error('任务已取消')
      const pool = this.pools.get(owner) ?? []
      this.pools.set(owner, pool)
      const slot = pool.find((s) => !s.busy && s.id) ?? (pool.length < this.max() ? this.add(pool) : undefined)
      if (slot) {
        slot.busy = true
        return { conversation: slot.id, release: (id, failed) => this.release(owner, slot, id, failed) }
      }
      await new Promise<void>((resolve) => {
        const list = this.waiters.get(owner) ?? []
        list.push(resolve)
        this.waiters.set(owner, list)
        signal?.addEventListener('abort', () => resolve(), { once: true })
      })
    }
  }

  /** 调用方自己指定了对话：记进池里，以后的图也能接着用 */
  remember(owner: string, id: string) {
    const pool = this.pools.get(owner) ?? []
    if (!pool.some((s) => s.id === id)) pool.push({ id, busy: false })
    this.pools.set(owner, pool)
  }

  private add(pool: Slot[]) {
    const s: Slot = { busy: false }
    pool.push(s)
    return s
  }

  private release(owner: string, slot: Slot, id?: string, failed?: boolean) {
    const pool = this.pools.get(owner) ?? []
    slot.busy = false
    if (id) slot.id = id
    // 失败的对话、或者开新对话却没拿到 id 的位置都丢掉，下次重新开
    if (failed || !slot.id) {
      const i = pool.indexOf(slot)
      if (i >= 0) pool.splice(i, 1)
    }
    // 同一个对话出现两次（调用方指定的和新开的撞了）只留一个
    const seen = new Set<string>()
    for (let i = pool.length - 1; i >= 0; i--) {
      const s = pool[i]!
      if (!s.id || s.busy) continue
      if (seen.has(s.id)) pool.splice(i, 1)
      else seen.add(s.id)
    }
    const w = this.waiters.get(owner)
    this.waiters.delete(owner)
    w?.forEach((f) => f())
  }
}
