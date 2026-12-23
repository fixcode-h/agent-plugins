import { op, ppost } from '../../api.ts'
import type { GtBatch } from './GtBatch.tsx'
import type { GtJob } from './gt-run/types.ts'
import { isPhaseKey, recordKey } from './gt-rows/phases.ts'
import type { Scenario } from './GtMenus.tsx'

/**
 * GameTest 页的批量运行和历史（GameTest 1.2）：从 GameTest.tsx 拆出来的纯数据部分，页面只管接线。
 */

/** gt.job 事件 → 页面的作业状态：事件不带全部步骤，只带最新一步，接到同一次 run 已有的列表后面 */
export function mergeJobEvent(old: GtJob | undefined, j: GtJob & { lastStep?: GtJob['steps'][number] }): GtJob {
  const steps = old?.runId === j.runId ? [...(old?.steps ?? [])] : []
  // 按段 + 调用链 + 路径认同一条：预备、结束、子脚本里的步骤 index 会和主流程的重（GameTest 2.8.0）
  // 同一条推两次只留一条；循环里同一步每轮各推一条（iter 不同）都留着，列表里由 callTree 合成一行并数执行次数
  const same = (a: GtJob['steps'][number], b: GtJob['steps'][number]) =>
    recordKey(a) === recordKey(b) && (a as { iter?: number }).iter === (b as { iter?: number }).iter
  if (j.lastStep && !steps.some((s) => same(s, j.lastStep!))) steps.push(j.lastStep)
  // 推送事件的 phase 是作业进度（progress / finished），跑到哪段在 section（GameTest 2.9.5）；
  // 不换的话卡片拿 progress 当段名，标题退回「第 27/39 步」、预备段一直显示等待。旧 GameTest 没有 section，按记录推
  const section = (j as { section?: unknown }).section
  const phase = isPhaseKey(section) ? section : isPhaseKey(j.phase) ? j.phase : undefined
  // 单独跑一个场景时 UE 会清掉上一份批量：事件里没有 batch 就是没有
  return { ...j, phase, steps }
}

/** 批量里已经有结论的场景个数 */
export const batchDone = (b?: GtBatch) =>
  (b?.items ?? []).filter((x) => x.status !== 'pending' && x.status !== 'running').length

/** 批量里游戏自己没了的场景数：aborted 里减掉人停的（GameTest 2.21.0 的 cancelled，旧版没有这个数） */
export const gameStoppedOf = (b: Pick<GtBatch, 'aborted' | 'cancelled'>) =>
  Math.max(0, (b.aborted ?? 0) - (b.cancelled ?? 0))

/** 场景里出现过的标签和各自的场景数（解析失败的不算），按名字排 */
export function batchTags(scenarios: Scenario[]): [string, number][] {
  const m = new Map<string, number>()
  for (const s of scenarios) if (!s.parseError) for (const tag of s.tags ?? []) m.set(tag, (m.get(tag) ?? 0) + 1)
  return [...m].sort((a, b) => a[0].localeCompare(b[0]))
}

/**
 * 每个场景最近 10 次的通过 / 失败串（gt.history 不带 scenario）。几百个场景超过返回上限时 UE 写成文件只回 file，
 * 这时由面板读文件；旧 GameTest 没有这个操作，返回空的，列表退回只看最近一次。
 * disk：编辑器没连上（没开或正忙），由面板直接读 history.json
 */
export async function loadHistory(project: string, disk = false): Promise<Record<string, string>> {
  try {
    const r = await op<{ scenarios?: Record<string, string>; file?: string }>(
      project,
      'gt.history',
      disk ? { disk: true } : {},
    )
    if (r.scenarios) return r.scenarios
    if (r.file) {
      const full =
        (await ppost<{ scenarios?: Record<string, string> }>(project, 'ext/gt/report', { file: r.file })) ?? {}
      return full.scenarios ?? {}
    }
  } catch {
    // 旧版 GameTest 没有 gt.history：不报错，列表照旧
  }
  return {}
}
