import { readFile } from 'node:fs/promises'
import type { UndoInfo } from '../op-undo.ts'
import { noChange } from '../safety/touched.ts'
import { t } from '../util.ts'

/**
 * 批量作业（UELink 2.14，协议文档「批量」）在面板这边的撤回：整批一条操作记录，撤回时把每个资源的撤回信息
 * 一次交给 UELink（asset.undo 的 items、set 的 items），也是一个批量作业。撤回信息从作业的 report 文件里取
 */

export { itemPaths } from '../safety/targets.ts'

export interface ReportStep {
  op: string
  state: 'ok' | 'failed' | 'skipped'
  item?: number
  phase?: string
  error?: string
  args?: Record<string, unknown>
  result?: Record<string, unknown>
}

/** 读作业的 report 文件（UE 写在 Saved/UELink/jobs/<作业号>.json）；读不到返回空。batch 是不截短的汇总 */
export async function readReport(
  file: unknown,
): Promise<{ steps: ReportStep[]; batch?: Record<string, unknown> } | undefined> {
  if (typeof file !== 'string' || !file) return undefined
  try {
    return JSON.parse(await readFile(file, 'utf8')) as { steps: ReportStep[]; batch?: Record<string, unknown> }
  } catch {
    return undefined
  }
}

/** 真改成功、之后没被回滚的步骤：这些资源现在还是改过的样子（编不过的也算，改动已经在里面了） */
export function applied(steps: ReportStep[]) {
  const undone = new Set(steps.filter((s) => s.phase === 'undo' && s.state === 'ok').map((s) => s.item))
  return steps.filter((s) => s.phase === 'apply' && s.state === 'ok' && !undone.has(s.item))
}

/**
 * 操作记录的撤回信息：有 tx 的走 asset.undo，set 用 prev 设回去；都没有的说明撤不回。
 * world 是改的时候那个世界：以前漏带，PIE 开着几个客户端时撤到了别的世界上（体检 M05）
 */
export async function batchUndo(
  op: string,
  res: Record<string, unknown>,
  args: Record<string, unknown> = {},
  world = '',
): Promise<UndoInfo> {
  const report = await readReport(res.report)
  if (!report) return { noUndo: t('读不到批量作业的结果文件，撤不回：没保存前用「放弃改动」') }
  // where 对不上跳过的、本来就是这样的没改过：不能拿它的当前值再写一遍，也不能叫人去放弃它的改动
  const done = applied(report.steps ?? []).filter((s) => !noChange(s.result))
  if (!done.length) return { noUndo: t('这一批没有改动留下') }
  const tx = done.filter((s) => typeof s.result?.tx === 'string' && s.result.tx)
  if (tx.length)
    return {
      undo: {
        op: 'asset.undo',
        // 倒序撤：和改的顺序相反
        args: { items: tx.reverse().map((s) => ({ path: s.args?.path, tx: s.result?.tx })), onError: 'keep' },
      },
    }
  if (op === 'set') {
    if (args.array || args.class) return { noUndo: t('加删元素、新建子对象不能自动撤回：反向再做一次') }
    const back = done.filter((s) => s.result && 'prev' in s.result)
    if (!back.length) return { noUndo: t('这一批没有改动留下') }
    return {
      undo: {
        op: 'set',
        args: {
          items: back.reverse().map((s) => ({ path: s.args?.path, prop: s.args?.prop, value: s.result?.prev })),
          ...(world && { world }),
          onError: 'keep',
        },
      },
    }
  }
  if (op === 'asset.rename') return { noUndo: t('改名已经写盘，不能自动撤回：反向再改一次名') }
  if (op === 'asset.delete') return { noUndo: t('删除已经写盘、又没有留备份，不能自动撤回：用版本管理还原') }
  if (op === 'asset.duplicate') return { noUndo: t('新建、复制不能自动撤回：没保存前用「放弃改动」，或者删掉它') }
  return { noUndo: t('这一批改动不能自动撤回：没保存前用「放弃改动」') }
}
