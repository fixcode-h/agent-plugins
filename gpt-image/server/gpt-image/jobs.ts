/**
 * 生图的任务箱：面板外的接入方调生图时，任务先登记在这里再跑（设计稿 §5、§8）。登记、等、取消、落盘续接都在面板共用的
 * 任务箱里（面板 server/plugins/mcp-endpoint/job-box.ts，ADR 0114），这里只加生图自己的字段：
 * - 外部 CLI 的一次调用多半 60 秒就超时（Codex 默认 tool_timeout_sec 60），一张图要一两分钟：
 *   工具最多等 wait_sec，没出图就交回任务号，任务接着跑，结果存在这里等它用 gptimage_status action=wait 来取；
 * - 正在跑的任务连同参数写进插件数据目录的 jobs.json：主机重启（面板重启、独立主机和面板交接）后，
 *   新主机读它，扩展手上还在跑的任务按原来的任务号续接，不重发、不重复耗额度；
 * - 每个接入方只看得到、取得到、取消得了自己的任务。
 * 做完的任务保留 24 小时（只是记录，图片照常存在保存目录里）。
 */
import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { JobBox, type Job, type JobRun } from '../plugins/mcp-endpoint/job-box.ts'
import { cancelError } from './host.ts'

/** 工具结果（不含图片内容） */
type Result = Record<string, unknown>

/** 通用的字段之外，生图多记的 */
interface ImageFields {
  /** 接入方显示名 */
  client: string
  tool: 'generate' | 'edit' | 'batch'
  /** 总进度 0–100；进度的文字是通用的 note */
  overall?: number
  /** 续接要的：原样的参数、相对路径按哪算、默认存哪、交给扩展的任务号 */
  args: Record<string, unknown>
  cwd: string
  outDir: string
  hostJobs: string[]
}

export type BoxJob = Job<Result> & ImageFields

export interface BoxRunCtl {
  signal: AbortSignal
  progress: (overall: number, message: string) => void
  hostJob: (id: string) => void
}

type Work = (ctl: BoxRunCtl) => Promise<Result>

export class ImageJobBox {
  private box: JobBox<Result, ImageFields>
  private file: string

  constructor(dataDir: string, onChange: () => void = () => {}) {
    this.file = path.join(dataDir, 'jobs.json')
    // 结果里不带图，只有路径：取走的也留满 24 小时，不按个数清
    this.box = new JobBox({ prefix: 'j', file: this.file, keepTaken: Infinity, onChange })
  }

  /** 当上主机时读一次（独立主机和面板交接时，另一边写的记录要接过来） */
  load() {
    upgradeFile(this.file)
    this.box.load()
  }

  /** 马上写盘：交接、退出前 */
  saveNow() {
    this.box.save(true)
  }

  /** 登记并开跑；work 的结果是工具结果对象，抛错按失败记 */
  start(meta: Pick<BoxJob, 'owner' | 'title' | keyof Omit<ImageFields, 'overall' | 'hostJobs'>>, work: Work): BoxJob {
    const job: BoxJob = this.box.start({ ...meta, hostJobs: [] }, (c) => this.run(job, work, c))
    return job
  }

  private async run(job: BoxJob, work: Work, c: JobRun): Promise<Result> {
    const ctl: BoxRunCtl = {
      signal: c.signal,
      progress: (overall, message) => {
        job.overall = Math.round(overall)
        c.note(message)
      },
      hostJob: (id) => {
        if (job.hostJobs.at(-1) !== id) job.hostJobs.push(id)
        // 马上写：扩展已经接了这个任务，这时主机没了，新主机靠它续接
        this.saveNow()
      },
    }
    // 失败的也要留下结果：里面有错误码和提醒，Agent 按它判断怎么办
    const fail = (r: Result) => ((job.result = r), new Error(String(r.error ?? '没有出图')))
    let r: Result
    try {
      // 刚登记就取消了：还没开跑，别再交给扩展
      if (c.signal.aborted) throw cancelError()
      r = await work(ctl)
    } catch (e) {
      const { message, code } = e as Error & { code?: string }
      throw fail({ ok: false, error: message, ...(code ? { code } : {}) })
    }
    if (r.ok === false && !r.items) throw fail(r)
    return r
  }

  get(owner: string, id: string) {
    return this.mine(owner).find((j) => j.id === id)
  }

  /** 等这个任务最多 ms 毫秒；返回当时的样子（还在跑就是 running） */
  wait(owner: string, id: string, ms: number, signal?: AbortSignal) {
    return this.box.wait(owner, id, ms, { signal })
  }

  /** 新的在前 */
  mine(owner: string): BoxJob[] {
    return this.box.mine(owner).sort((a, b) => b.startedAt - a.startedAt)
  }

  /** 正在跑的有几个 */
  busy() {
    return this.box.busy()
  }

  cancel(owner: string, id: string) {
    return this.box.cancel(owner, id)
  }

  /** 读文件时还在跑的任务：交给 again 重新挂上（续接），返回接上的个数；again 返回文字就按这个原因记成失败 */
  restore(again: (j: BoxJob) => Work | string) {
    return this.box.restore((j) => {
      const work = again(j)
      if (typeof work !== 'string') return (c) => this.run(j, work, c)
      j.result = { ok: false, error: work, code: 'interrupted' }
      return work
    })
  }
}

/**
 * 1.5 以前的 jobs.json 里标题叫 summary、进度叫 message：换成现在的名字再读，不然升级时正在画的那张接不上。
 * 不能只在升级时换一次：旧版的独立主机可能还在跑，把端口交给新版面板之前会照旧格式再写一遍
 */
function upgradeFile(file: string) {
  try {
    const list = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>[]
    if (!Array.isArray(list) || !list.some((j) => j && 'summary' in j)) return
    const next = list.map(({ summary, message, ...j }) => ({ title: summary, note: message, ...j }))
    const tmp = `${file}.${process.pid}.tmp`
    writeFileSync(tmp, JSON.stringify(next))
    renameSync(tmp, file)
  } catch {
    // 还没有记录、写坏了或者写不下：当没有，只影响续接
  }
}

/** 给 Agent 看的任务样子：没做完给进度，做完给结果 */
export function jobView(j: BoxJob) {
  return {
    job: j.id,
    state: j.state,
    tool: j.tool,
    summary: j.title,
    ...(j.state === 'running'
      ? { overall: j.overall ?? 0, ...(j.note ? { message: j.note } : {}) }
      : { result: j.result }),
    elapsedSec: Math.round(((j.endedAt ?? Date.now()) - j.startedAt) / 1000),
  }
}
