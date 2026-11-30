/**
 * ue_gametest action=job 在工具里等（面板 ADR 0067 第 5 节：一分钟内能等到的在工具里等到再返回，不让 Agent 轮询）。
 * 以前 job 调一次马上返回，Agent 一次碰杯测试里调了 333 次。现在等到下面任一情况才返回：
 * 跑完（busy=false）、多了失败的步骤、批量里又跑完一个场景、或等满 waitMs。
 * gt.job 的推送通道只在 UE 页开着时连（stream.ts），工具里不能指望它，所以在这里隔一秒读一次 gt.job。
 */
export type JobRec = Record<string, unknown>

interface Batch {
  current?: number
  passed?: number
  failed?: number
}

/** 默认等多久：留出余量，整个工具调用不超过一分钟 */
export const JOB_WAIT_DEFAULT_MS = 45000
export const JOB_WAIT_MAX_MS = 55000

/** 进度的「指纹」：失败数、跑到哪段（预备段跑完是 Agent 判断「游戏起来了没」的节点）、批量里完成到第几个；变了就该让 Agent 看一眼 */
function mark(j: JobRec) {
  const b = (j.batch ?? {}) as Batch
  return `${Number(j.failed ?? 0)}|${String(j.phase ?? '')}|${b.current ?? ''}|${Number(b.passed ?? 0) + Number(b.failed ?? 0)}`
}

/** 还在跑、又没什么变化时，步骤只留最后几步：碰杯测试里一次 job 回 50 步，大半是 Agent 已经看过的 */
const QUIET_STEPS = 3

function slim(j: JobRec): JobRec {
  return Array.isArray(j.steps) && j.steps.length > QUIET_STEPS
    ? { ...j, steps: j.steps.slice(-QUIET_STEPS), stepsOmitted: j.steps.length - QUIET_STEPS }
    : j
}

export interface WaitOpts {
  waitMs: number
  intervalMs?: number
  sleep?: (ms: number) => Promise<void>
  now?: () => number
  /** 每读到一次作业就回调（等待时实时报进度，见 jobProgress）；编辑器卡住读不到时 job 是上一次的、stuck 是原因 */
  onTick?: (job: JobRec, waitedMs: number, stuck?: string) => void
}

const PHASE_NAME: Record<string, string> = { setup: '预备', steps: '开始', teardown: '结束' }

/**
 * 等待中报给对话的一行进度（用户 2026-11-30：job 等 45 秒卡片上「没有输出」，看不出跑到哪）：
 * 段和段内进度、正在跑的步骤、失败数、已等几秒。字段都是 gt.job 已有的，旧版 GameTest 少了哪个就不写哪个
 */
export function jobProgress(j: JobRec, waitedMs: number, stuck?: string) {
  const parts: string[] = []
  const phase = String(j.phase ?? '')
  const ph = ((j.phases ?? {}) as Record<string, { done?: number; total?: number }>)[phase]
  if (phase) parts.push(`${PHASE_NAME[phase] ?? phase}段${ph?.total ? ` ${ph.done ?? 0}/${ph.total}` : ''}`)
  const b = (j.batch ?? {}) as Batch & { total?: number }
  if (b.current !== undefined) parts.push(`批量第 ${Number(b.current) + 1}${b.total ? `/${b.total}` : ''} 个`)
  const steps = Array.isArray(j.steps) ? (j.steps as JobRec[]) : []
  const last = steps[steps.length - 1]
  const at = String(j.at ?? '')
  const name = String(last?.title ?? last?.id ?? at ?? '')
  if (name) parts.push(`${at && last?.id !== at ? `正在 ${at}，上一步` : ''}${name}${last?.iter !== undefined ? `（第 ${Number(last.iter) + 1} 轮）` : ''}`)
  if (Number(j.failed ?? 0) > 0) parts.push(`已失败 ${j.failed} 步`)
  if (j.status === 'paused') parts.push('停住了')
  if (stuck) parts.push(`编辑器暂时没回应：${stuck}`)
  parts.push(`已等 ${Math.round(waitedMs / 1000)} 秒`)
  return parts.join(' · ')
}

/** 返回最后一次读到的作业；还在跑时带 stillRunning + hint，让 Agent 知道要再调一次 */
export async function waitJob(read: () => Promise<JobRec>, o: WaitOpts): Promise<JobRec> {
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const now = o.now ?? Date.now
  const interval = o.intervalMs ?? 1000
  const waitMs = Math.max(0, Math.min(o.waitMs, JOB_WAIT_MAX_MS))
  const start = now()
  let job = await read()
  o.onTick?.(job, 0)
  const first = mark(job)
  // 跑着的时候编辑器卡住（加载、断点）：gt.job 读不到不算作业没了，接着等它恢复；
  // GameTest 2.9 起卡住的时间不算步骤超时，恢复后作业照常往下走（用户 2026-11-28：卡住被当成断开）
  let stuck = ''
  // 停在 to / through 或断点上（status=paused）：busy 还是 true，但不会自己往下走，马上返回
  while (job.busy === true && job.status !== 'paused' && mark(job) === first && now() - start < waitMs) {
    await sleep(interval)
    try {
      job = await read()
      stuck = ''
    } catch (e) {
      stuck = (e as Error).message
    }
    o.onTick?.(job, now() - start, stuck || undefined)
  }
  if (job.busy !== true || waitMs === 0) return job
  if (job.status === 'paused')
    return {
      ...job,
      paused: true,
      hint: '停在这里了（to / through / 断点），游戏现场留着：看完后 action=run resume=true 从这里接着跑，不要就 action=stop',
    }
  const waited = Math.round((now() - start) / 1000)
  if (stuck)
    return {
      ...job,
      stillRunning: true,
      stuck,
      hint: `编辑器暂时没回应（见 stuck），作业还在、不是断开：恢复后接着跑，再调一次 job 接着等，不要重跑或重启`,
    }
  const quiet = mark(job) === first
  return {
    ...(quiet ? slim(job) : job),
    stillRunning: true,
    hint: quiet
      ? `等了 ${waited} 秒还在跑：再调一次 job 接着等，不用 sleep`
      : '进度有变化（有步骤失败、进了下一段或批量里又跑完一个）：先看这次的结果，再调 job 接着等',
  }
}

/**
 * 等上一次 run 收尾（GameTest 2.10.0 起停 PIE、stop 都是下一帧才真正结束）：stop 后马上 run、停 PIE 后马上开，
 * 以前会撞上「已有测试在跑」。最多等 waitMs，等不到返回最后一次读到的作业（busy 仍是 true），由调用方说清楚
 */
export async function waitIdle(read: () => Promise<JobRec>, o: WaitOpts): Promise<JobRec> {
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const now = o.now ?? Date.now
  const start = now()
  let job = await read()
  while (job.busy === true && now() - start < o.waitMs) {
    await sleep(o.intervalMs ?? 300)
    job = await read()
  }
  return job
}
