import { readReport, type ReportStep } from '../batch/undo.ts'
import { runOp, type OpCtx } from '../ops.ts'
import { objectPathOf, packageOf } from '../safety/targets.ts'
import { compilable, gateMessage, judgeCompile } from './gate.ts'

/**
 * 保存前（默认，compile=false 才跳过）先把要保存的蓝图一起编一遍（UELink 2.14 的批量 bp.compile），有没通过的就整批不保存，
 * 把错误交给 Agent 修。
 * 先编译后保存而不是存完再编：保存时 P4 会签出进变更列表，编不过的版本一旦写盘就进了版本管理的改动里。
 * 改、编译、保存连成一次调用；写盘只经 safety/save.ts（ue_save、网页保存、换地图前保存都走它）。
 * 不是蓝图的包（DataTable、贴图……）编译时报「不是蓝图」，不算失败
 */

/** long-ops.ts 的 runAsJob 对旧桥接（没有批量）的报错 */
const NO_BATCH = /不支持批量/

export interface CompileGate {
  /** 可以保存 */
  ok: boolean
  /** 不能保存时给 Agent 的说明 */
  message?: string
  compiled?: number
  /** 还在编：作业号，编完接着判断（gateOfJob） */
  job?: string
  /** 还在编、又问不到进度的原因（UE 停在断点、游戏线程卡住，long-ops.ts 的 waitJob）：要告诉等的人 */
  stuck?: string
}

export interface GateOptions {
  /** 用到它们的蓝图编不过也照存（本来就编不过的） */
  ignoreAffected?: boolean
  /** 说明是给用户看的（网页保存）：不写工具名 */
  forUser?: boolean
}

export async function compileBeforeSave(ctx: OpCtx, packages: string[], opts: GateOptions = {}): Promise<CompileGate> {
  const pkgs = [...new Set(packages.map(packageOf))].filter(compilable)
  if (!pkgs.length) return { ok: true, compiled: 0 }
  let res: Record<string, unknown>
  try {
    // 写全对象路径：只给包名时 UELink 2.28 及以前会找到包本身，报「不是蓝图」就漏编了
    res = await runOp(ctx, 'bp.compile', { paths: pkgs.map(objectPathOf), onError: 'keep' }, 1800000, { job: true })
  } catch (e) {
    // UELink 2.14 之前没有批量编译：逐个编，保存前编译不能因为桥接旧就跳过
    if (!NO_BATCH.test((e as Error).message)) throw e
    return verdict(pkgs, await compileOneByOne(ctx, pkgs), opts)
  }
  return gateOfJob(pkgs, res, opts)
}

/** 批量编译作业的回包 → 能不能保存；还没编完时带回作业号 */
export async function gateOfJob(packages: string[], res: Record<string, unknown>, opts: GateOptions = {}) {
  if (!res.batch) {
    const job = String(res.job ?? '')
    if (job) return { ok: false, job, ...(res.stuck ? { stuck: String(res.stuck) } : {}) } as CompileGate
    return { ok: false, message: '没拿到编译结果，没有保存：再调一次 ue_save' } as CompileGate
  }
  const pkgs = [...new Set(packages.map(packageOf))].filter(compilable)
  const report = await readReport(res.report)
  if (!report)
    return {
      ok: false,
      message: `编译跑完了，但读不到结果文件 ${res.report ?? ''}，不知道有没有编过，没有保存：再调一次 ue_save`,
    } as CompileGate
  return verdict(pkgs, report.steps ?? [], opts, String(res.report ?? ''))
}

function verdict(pkgs: string[], steps: ReportStep[], opts: GateOptions, report = ''): CompileGate {
  const v = judgeCompile(pkgs, steps, opts.forUser ? null : report)
  const message = gateMessage(v, opts.ignoreAffected, opts.forUser)
  return message ? { ok: false, message, compiled: v.compiled } : { ok: true, compiled: v.compiled }
}

/** 旧桥接：一个包一个包编，结果拼成和批量报告一样的形状，走同一套判断 */
async function compileOneByOne(ctx: OpCtx, pkgs: string[]): Promise<ReportStep[]> {
  const steps: ReportStep[] = []
  for (const pkg of pkgs) {
    const args = { path: objectPathOf(pkg) }
    try {
      const result = await runOp(ctx, 'bp.compile', args, 300000)
      steps.push({ op: 'bp.compile', state: 'ok', args, result })
    } catch (e) {
      steps.push({ op: 'bp.compile', state: 'failed', args, error: (e as Error).message })
    }
  }
  return steps
}
