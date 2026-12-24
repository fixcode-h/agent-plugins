import type { ReportStep } from '../batch/undo.ts'
import { packageOf } from '../safety/targets.ts'
import { t } from '../util.ts'

/**
 * 保存前编译的结论（纯函数，单测直接跑）：只有明确编过了、或明确不是蓝图的才放行。
 * 以前是「看到失败才拦」：结果文件读不到、作业被取消、步数对不上都当成通过；
 * 「不是蓝图（是 Package）」也当成不是蓝图放过去，实际上是没编（体检 P10 / M01）
 */

/** 桥接对非蓝图资源的报错（AgentPanelEditorShared.cpp 的 LoadBlueprint：「X 不是蓝图（是 Y）」） */
const NOT_BP = /不是蓝图/
/** 找到的是包本身，不是资源：没编过，不能算「不是蓝图」 */
const IS_PACKAGE = /是 Package[）)]/

export interface CompileVerdict {
  /** 没编过的，和说不清编没编过的 */
  bad: string[]
  /** 自己编过了，但用到它的蓝图编不过 */
  affected: string[]
  /** 真编了几个蓝图 */
  compiled: number
}

interface CompileResult {
  status?: string
  errors?: number
  affected?: { path?: string; why?: string; status?: string }[]
}

/** 参与编译的包：引擎脚本包、临时包、世界分区的外部 Actor 包里没有蓝图资源 */
export const compilable = (pkg: string) =>
  pkg.startsWith('/') && !/^\/(Script|Engine|Temp|Memory)\//i.test(pkg) && !/__External(Actors|Objects)__/.test(pkg)

/** 一个包的一次编译结果 → 问题（没问题回 undefined） */
export function oneProblem(
  pkg: string,
  step: Pick<ReportStep, 'state' | 'error' | 'result'> | undefined,
  /** 去哪看详细的，写给 Agent；给用户看的（网页保存）传 null，不写工具名 */
  report: string | null = '',
) {
  const where =
    report === null
      ? ''
      : report
        ? `看 ${report} 里这一步的 compile，或单独 ue_compile`
        : `ue_compile path=${pkg} 看节点`
  if (!step) return `- ${pkg}：没有编译结果`
  if (step.state === 'skipped') return `- ${pkg}：没有轮到编译（前面的停下了或被取消）`
  if (step.state === 'failed') {
    const why = step.error ?? ''
    if (NOT_BP.test(why) && !IS_PACKAGE.test(why)) return undefined
    return `- ${pkg}：${why.slice(0, 300) || '编译失败'}`
  }
  const c = step.result?.compile as CompileResult | undefined
  if (!c?.status) return `- ${pkg}：没有编译结果`
  if (c.status === 'error')
    return `- ${pkg}：${c.errors ? `${c.errors} 个编译错误` : '编译出错'}${where && `（${where}）`}`
  return undefined
}

export function judgeCompile(pkgs: string[], steps: ReportStep[], report: string | null = ''): CompileVerdict {
  const byPkg = new Map<string, ReportStep>()
  for (const s of steps) if (s.phase !== 'undo') byPkg.set(packageOf(s.args?.path), s)
  const bad: string[] = []
  const affected = new Map<string, string>()
  let compiled = 0
  const mine = new Set(pkgs.map(packageOf))
  for (const pkg of pkgs.map(packageOf)) {
    const step = byPkg.get(pkg)
    const why = oneProblem(pkg, step, report)
    if (why) bad.push(why)
    const c = step?.result?.compile as CompileResult | undefined
    if (c?.status) compiled++
    for (const a of c?.affected ?? []) {
      const p = packageOf(a.path)
      if (a.status === 'error' && p && !mine.has(p)) affected.set(p, pkg)
    }
  }
  return { bad, affected: [...affected].map(([p, by]) => `- ${p}（用到了 ${by}）`), compiled }
}

/** 给 Agent 的一句话：为什么没保存、怎么办；可以保存时回 undefined */
export function gateMessage(v: CompileVerdict, ignoreAffected = false, forUser = false): string | undefined {
  const list = (xs: string[]) => xs.slice(0, 20).join('\n') + (xs.length > 20 ? `\n…还有 ${xs.length - 20} 个` : '')
  if (forUser) {
    const head = v.bad.length
      ? t('有 {n} 个蓝图没编过，一个都没有保存：', { n: v.bad.length })
      : v.affected.length && !ignoreAffected
        ? t('要保存的蓝图自己编过了，但有 {n} 个用到它们的蓝图编不过，一个都没有保存：', { n: v.affected.length })
        : ''
    return head
      ? `${head}\n${list(v.bad.length ? v.bad : v.affected)}\n${t('在编辑器里打开它们修好再存；确认没关系也可以照样保存。')}`
      : undefined
  }
  if (v.bad.length) return `有 ${v.bad.length} 个蓝图没编过，整批没有保存：\n${list(v.bad)}\n修好后再 ue_save`
  if (v.affected.length && !ignoreAffected)
    return (
      `要保存的蓝图自己编过了，但有 ${v.affected.length} 个用到它们的蓝图编不过，整批没有保存：\n${list(v.affected)}\n` +
      '是这次改动弄坏的就先修（改回变量、函数的名字和参数，或把它们一起改好）；确认它们在这次改动之前就编不过，再带 ignoreAffected=true 保存'
    )
  return undefined
}
