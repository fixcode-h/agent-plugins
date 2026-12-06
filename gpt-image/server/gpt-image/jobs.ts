/**
 * 任务箱：面板外的接入方调生图时，任务先登记在这里再跑（设计稿 §5、§8）。
 * - 外部 CLI 的一次调用多半 60 秒就超时（Codex 默认 tool_timeout_sec 60），一张图要一两分钟：
 *   工具最多等 wait_sec，没出图就交回任务号，任务接着跑，结果存在这里等它用 gptimage_status action=wait 来取；
 * - 正在跑的任务连同参数写进插件数据目录的 jobs.json：主机重启（面板重启、独立主机和面板交接）后，
 *   新主机读它，扩展手上还在跑的任务按原来的任务号续接，不重发、不重复耗额度；
 * - 每个接入方只看得到、取得到、取消得了自己的任务。
 * 做完的任务保留 24 小时（只是记录，图片照常存在保存目录里）。
 */
import { randomBytes } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'

export type BoxState = 'running' | 'done' | 'failed' | 'cancelled'

export interface BoxJob {
  id: string
  owner: string
  /** 接入方显示名 */
  client: string
  tool: 'generate' | 'edit' | 'batch'
  summary: string
  state: BoxState
  startedAt: number
  endedAt?: number
  overall?: number
  message?: string
  /** 工具结果（不含图片内容） */
  result?: Record<string, unknown>
  /** 续接要的：原样的参数、相对路径按哪算、默认存哪、交给扩展的任务号 */
  args: Record<string, unknown>
  cwd: string
  outDir: string
  hostJobs: string[]
}

export interface BoxRunCtl {
  signal: AbortSignal
  progress: (overall: number, message: string) => void
  hostJob: (id: string) => void
}

const KEEP_MS = 24 * 3600_000
const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((r) => {
    const t = setTimeout(r, ms)
    signal?.addEventListener('abort', () => (clearTimeout(t), r()), { once: true })
  })

export class JobBox {
  private jobs = new Map<string, BoxJob>()
  private ctls = new Map<string, AbortController>()
  private done = new Map<string, Promise<void>>()
  private file: string
  /** 读文件时还在跑的：交给 restore() 续接 */
  private interrupted: BoxJob[] = []
  private saveTimer?: ReturnType<typeof setTimeout>

  constructor(
    dataDir: string,
    private onChange: () => void = () => {},
  ) {
    this.file = path.join(dataDir, 'jobs.json')
  }

  /** 当上主机时读一次（独立主机和面板交接时，另一边写的记录要接过来） */
  load() {
    this.jobs.clear()
    this.interrupted = []
    try {
      const list = JSON.parse(readFileSync(this.file, 'utf8')) as BoxJob[]
      const now = Date.now()
      for (const j of Array.isArray(list) ? list : []) {
        if (!j?.id || !j.owner) continue
        if (j.state !== 'running' && now - (j.endedAt ?? j.startedAt) > KEEP_MS) continue
        this.jobs.set(j.id, j)
        if (j.state === 'running') this.interrupted.push(j)
      }
    } catch {
      // 还没有记录
    }
  }

  private save() {
    clearTimeout(this.saveTimer)
    this.saveTimer = setTimeout(() => this.saveNow(), 300)
  }

  saveNow() {
    clearTimeout(this.saveTimer)
    try {
      mkdirSync(path.dirname(this.file), { recursive: true })
      const tmp = `${this.file}.${process.pid}.tmp`
      writeFileSync(tmp, JSON.stringify([...this.jobs.values()]))
      renameSync(tmp, this.file)
    } catch {
      // 写不下只影响重启后续接
    }
  }

  /** 登记并开跑；run 的结果是工具结果对象，抛错按失败记 */
  start(
    meta: Pick<BoxJob, 'owner' | 'client' | 'tool' | 'summary' | 'args' | 'cwd' | 'outDir'> & { id?: string },
    run: (ctl: BoxRunCtl) => Promise<Record<string, unknown>>,
  ): BoxJob {
    const job: BoxJob = {
      ...meta,
      id: meta.id ?? 'j_' + randomBytes(6).toString('hex'),
      state: 'running',
      startedAt: Date.now(),
      hostJobs: [],
    }
    this.jobs.set(job.id, job)
    const ctl = new AbortController()
    this.ctls.set(job.id, ctl)
    this.save()
    this.onChange()
    const p = run({
      signal: ctl.signal,
      progress: (overall, message) => {
        job.overall = Math.round(overall)
        job.message = message
      },
      hostJob: (id) => {
        job.hostJobs.push(id)
        this.saveNow()
      },
    }).then(
      (r) => {
        job.result = r
        job.state = r.ok === false && !r.items ? 'failed' : 'done'
      },
      (e) => {
        job.state = ctl.signal.aborted ? 'cancelled' : 'failed'
        job.result = { ok: false, error: (e as Error).message, ...((e as any).code ? { code: (e as any).code } : {}) }
      },
    )
    this.done.set(
      job.id,
      p.finally(() => {
        job.endedAt = Date.now()
        this.ctls.delete(job.id)
        this.done.delete(job.id)
        this.save()
        this.onChange()
      }),
    )
    return job
  }

  get(owner: string, id: string) {
    const j = this.jobs.get(id)
    return j && j.owner === owner ? j : undefined
  }

  /** 等这个任务最多 ms 毫秒；返回当时的样子（还在跑就是 running） */
  async wait(owner: string, id: string, ms: number, signal?: AbortSignal) {
    const j = this.get(owner, id)
    if (!j) return undefined
    const p = this.done.get(id)
    if (p && ms > 0) await Promise.race([p, sleep(ms, signal)])
    return j
  }

  mine(owner: string) {
    return [...this.jobs.values()].filter((j) => j.owner === owner).sort((a, b) => b.startedAt - a.startedAt)
  }

  running() {
    return [...this.jobs.values()].filter((j) => j.state === 'running')
  }

  cancel(owner: string, id: string) {
    const j = this.get(owner, id)
    const c = j && this.ctls.get(id)
    if (!c) return false
    c.abort(new Error('任务已取消'))
    return true
  }

  /** 读文件时还在跑的任务：交给 again 重新挂上（续接），返回挂上的个数 */
  restore(again: (j: BoxJob) => ((ctl: BoxRunCtl) => Promise<Record<string, unknown>>) | string) {
    const list = this.interrupted
    this.interrupted = []
    for (const j of list) {
      const r = again(j)
      if (typeof r === 'string') {
        j.state = 'failed'
        j.endedAt = Date.now()
        j.result = { ok: false, error: r, code: 'interrupted' }
        continue
      }
      this.jobs.delete(j.id)
      this.start({ ...j }, r)
    }
    this.save()
    return list.length
  }
}

/** 给 Agent 看的任务样子：没做完给进度，做完给结果 */
export function jobView(j: BoxJob) {
  return {
    job: j.id,
    state: j.state,
    tool: j.tool,
    summary: j.summary,
    ...(j.state === 'running'
      ? { overall: j.overall ?? 0, ...(j.message ? { message: j.message } : {}) }
      : { result: j.result }),
    elapsedSec: Math.round(((j.endedAt ?? Date.now()) - j.startedAt) / 1000),
  }
}
