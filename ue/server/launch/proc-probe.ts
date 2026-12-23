import { alive, run } from '../util.ts'

/**
 * 便宜的进程探测：一次 tasklist（不带 /v，不查窗口标题）看系统里有没有 UE 编辑器、VS 在跑。
 *
 * 为什么要它：UE 页开着时每 3 秒算一次概况，以前不管有没有进程都直接上重的——每 10 秒起一次 PowerShell 查命令行、
 * 每 5 秒一次 tasklist /v 查窗口标题，编辑器和 VS 都没开时也一样。现在先看有没有、是不是还是上次那几个，
 * 有新的才起重的（heavyQuery），没变就一直用上次的结果。
 * 一次不带筛选地列全部、编辑器和 VS 共用：两边各筛一次就是两个进程，而且筛不到时 tasklist 打印的那句提示随系统语言变，
 * 分不出「没有」和「没查成」。只在 Windows 上用（调用方判断）
 */
export interface Proc {
  name: string
  pid: number
}

/**
 * 概况 3 秒算一次，5 秒的意思是隔一拍查一次（每 6 秒）：编辑器刚打开，最晚一拍加一次 PowerShell（1–2 秒）就显示出来。
 * 关掉不用等它：记着的 PID 每次都用 signal 0 核对，退出了当场去掉
 */
const PROBE_TTL_MS = 5000

let last: { at: number; list: Proc[] | undefined } | undefined // 模块状态：运行时
let job: Promise<Proc[] | undefined> | undefined

/** CSV 一行的各列（tasklist /fo csv：每列都带引号，引号本身写成两个） */
export const csvCols = (line: string) => [...line.matchAll(/"((?:[^"]|"")*)"/g)].map((m) => m[1].replace(/""/g, '"'))

/** tasklist 的 CSV（不带表头）：映像名、PID、会话名、会话#、内存。列名随系统语言变，按位置取 */
export function parseProcs(text: string): Proc[] {
  const out: Proc[] = []
  for (const line of text.split(/\r?\n/)) {
    const [name, id] = csvCols(line)
    const pid = Number(id)
    if (name && id && Number.isFinite(pid)) out.push({ name, pid })
  }
  return out
}

/** 名字对得上、还活着的进程；查不成（没有 tasklist、超时）返回空，调用方照旧直接查重的，不当成「没有进程」 */
export async function procsNamed(re: RegExp): Promise<Proc[] | undefined> {
  if (!last || Date.now() - last.at >= PROBE_TTL_MS) {
    if (!job) {
      const at = Date.now()
      const mine = run('tasklist', ['/fo', 'csv', '/nh'], { timeout: 5000 }).then((r) => {
        // 系统里不可能一个进程都没有：认不出一行就是没查成
        const list = r.code === 0 ? parseProcs(r.out) : []
        const got = list.length ? list : undefined
        // 查的这一会儿里点了启动 / 关闭（forgetProcs）：这份是点之前的，不记下来
        if (job === mine) {
          last = { at, list: got }
          job = undefined
        }
        return got
      })
      job = mine
    }
    return pick(await job, re)
  }
  return pick(last.list, re)
}

const pick = (list: Proc[] | undefined, re: RegExp) => list?.filter((x) => re.test(x.name) && alive(x.pid))

interface Entry<T> {
  key?: string
  at: number
  ttl: number
  value?: T
  sig?: string
  job?: { key?: string; p: Promise<T | undefined> }
}

export interface HeavyQuery<T> {
  /**
   * key 是这次探测到的进程（PID 连起来）；探测没成时不给，按最短间隔查。
   * query 没查成（超时、起不来）返回 undefined：进程还是那几个就接着给上次查到的，没有上次的就给 undefined
   */
  get: (id: string, key: string | undefined, query: () => Promise<T | undefined>) => Promise<T | undefined>
  /** 上次的结果，正在重查时先用它 */
  peek: (id: string) => T | undefined
}

const caches: Map<string, Entry<unknown>>[] = [] // 模块状态：接线，forgetProcs 时一起作废

/**
 * 重的查询（PowerShell、tasklist /v）按「还是不是那几个进程」记结果：进程变了马上重查；没变就先按 minMs 复查
 * （刚起来的进程命令行、窗口标题可能还没有），连着没变化就翻倍拉长到 maxMs。
 * 没查成的不算「没变化」，间隔不拉长：机器忙着编译、编着色器时 PowerShell 常常超时，拉长的话编辑器开着页面上几分钟都说没开
 */
export function heavyQuery<T>(minMs: number, maxMs: number): HeavyQuery<T> {
  const entries = new Map<string, Entry<T>>()
  caches.push(entries as Map<string, Entry<unknown>>)
  return {
    get(id, key, query) {
      let e = entries.get(id)
      if (!e) entries.set(id, (e = { at: 0, ttl: minMs }))
      const entry = e
      if (entry.job && entry.job.key === key) return entry.job.p
      if (entry.sig !== undefined && entry.key === key && Date.now() - entry.at < entry.ttl)
        return Promise.resolve(entry.value)
      const p = query().then((got) => {
        if (entry.job?.p !== p) return got
        const known = key !== undefined && entry.key === key && entry.sig !== undefined
        const value = got === undefined && known ? entry.value : got
        const sig = JSON.stringify(value) ?? ''
        const same = got !== undefined && known && entry.sig === sig
        Object.assign(entry, {
          key,
          at: Date.now(),
          ttl: same ? Math.min(entry.ttl * 2, maxMs) : minMs,
          value,
          sig,
          job: undefined,
        })
        return value
      })
      entry.job = { key, p }
      return p
    },
    peek: (id) => entries.get(id)?.value,
  }
}

/**
 * 面板自己启动、关掉了编辑器或 VS：探测和重的查询都作废，下一次问就重新查，不等间隔。
 * 上次的结果留着（只标成过期），重查的这一两秒里页面照旧显示，不闪成「没开」
 */
export function forgetProcs() {
  last = undefined
  job = undefined
  for (const m of caches)
    for (const e of m.values()) {
      e.at = 0
      e.job = undefined
    }
}
