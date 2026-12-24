import type { ReportStep } from '../batch/undo.ts'
import { isLevelPath } from '../op-kind.ts'
import type { HistoryItem } from '../types.ts'
import { isRuntimePath, itemPaths, packageOf, targetKind } from './targets.ts'

/** 一次改动动到了哪些包、算不算运行时改动：占用、保存范围、收尾提醒共用。纯函数，单测直接跑 */

/** where 对不上跳过的、本来就是这样的（UELink 2.29 起报）：UE 没写、没标脏，也没有撤回号 */
export const noChange = (res: Record<string, unknown> | undefined) => res?.skipped === true || res?.unchanged === true

/** 值没变时会报 unchanged 的几个：别的操作没有这个字段，不替它们下结论 */
const TELLS_UNCHANGED = ['set', 'bp.edit', 'datatable.set']

/** 这次写操作动到的资源包：参数里的目标，加上 UE 回的连带弄脏、新建、导入、改名后的 */
export function touchedPackages(op: string, args: Record<string, unknown>, res: Record<string, unknown>): string[] {
  const out = new Set<string>()
  const add = (v: unknown) => {
    const p = typeof v === 'string' ? v : v && typeof v === 'object' ? pathIn(v as Record<string, unknown>) : ''
    if (p.startsWith('/') && !isRuntimePath(p)) out.add(packageOf(p))
  }
  // 编译不改内容：参数里的那几个不算动过，只算连带新弄脏的。算进去的话，用户改了一半的蓝图被编译一次就成了
  // 「这个对话改的」，不写 packages 的保存会存它，放弃改动会不问就丢掉它。
  // 删除也只算连带的（强删时被改掉引用的那几个）：删掉的已经没有东西要存了
  if (op === 'bp.compile' || op === 'asset.delete') {
    for (const v of list(res.dirtied)) add(v)
    return [...out]
  }
  // 什么都没改的不能记成「这个对话改的」：包没脏，用户之后手动改了它，不写 packages 的保存、放弃会把他的改动算进来
  if (TELLS_UNCHANGED.includes(op) && noChange(res)) return []
  for (const p of itemPaths(args)) add(p)
  add(args.path)
  // 编辑器里打开的关卡：路径和运行时对象一样，UE 说改的是关卡（不是运行中的游戏）时记到这张图上。
  // 关卡原来就有没保存的改动时 dirtied 里没有它，只看 dirtied 会漏
  if (op === 'set' && res.asset === true && isLevelPath(String(args.path ?? ''))) out.add(packageOf(args.path))
  // 放、删 Actor：旧 UELink 的 dirtied 里没有关卡
  add((res.actor as { level?: string } | undefined)?.level)
  for (const d of list(res.destroyed)) add((d as { level?: string } | undefined)?.level)
  // 复制、改名：新的那个才是接着要保存的
  add(args.to)
  if (Array.isArray(args.items)) for (const i of args.items) add((i as { to?: unknown })?.to)
  add(res.package)
  add(res.path)
  for (const key of ['dirtied', 'changed', 'created', 'objects', 'items']) for (const v of list(res[key])) add(v)
  // 导入的结果：items: [{file, objects: [资源路径]}]
  if (op === 'asset.import' && Array.isArray(res.items))
    for (const i of res.items as { objects?: unknown[] }[]) for (const o of i.objects ?? []) add(o)
  return [...out]
}

const list = (v: unknown) => (Array.isArray(v) ? (v as unknown[]) : [])

/** 批量作业里真改了、之后没撤回的每一步（连同改完那次编译）动到的包：回包顶层只有汇总，连带弄脏的只在结果文件的每一步里 */
export function touchedBySteps(op: string, steps: ReportStep[]): string[] {
  const undone = new Set(steps.filter((s) => s.phase === 'undo' && s.state === 'ok').map((s) => s.item))
  const kept = steps.filter(
    (s) => s.state === 'ok' && !undone.has(s.item) && !['dryRun', 'undo'].includes(s.phase ?? ''),
  )
  return [...new Set(kept.flatMap((s) => touchedPackages(s.op || op, s.args ?? {}, s.result ?? {})))]
}

const pathIn = (o: Record<string, unknown>) =>
  typeof o.package === 'string' ? o.package : typeof o.path === 'string' ? o.path : ''

/**
 * 运行时改动：改的是正在运行的游戏或编辑器状态，停了就没，留着会让后面的结论不准。
 * 资源改动（撤回走编辑器事务，或保存前的备份）不算：以前一起列进「运行时改动没撤回」，
 * Agent 照做就把刚改好、存好的资源撤掉（体检 P13）
 */
export function isRuntimeChange(it: Pick<HistoryItem, 'undo' | 'undoOf'>): boolean {
  // 撤回那一步自己也记了一条、也能再撤，但不是又改了一处：算进来的话，「全部撤回」和收尾提醒会把刚撤掉的又改回去
  if (it.undoOf) return false
  const u = it.undo
  if (!u || u.op.startsWith('asset.') || u.op === RESTORE_OP) return false
  return u.op !== 'set' || targetKind(u.args) !== 'asset'
}

/** 操作记录里「还原到保存前」的撤回：不发给 UE，由 safety/backup.ts 用备份的文件盖回去 */
export const RESTORE_OP = 'backup.restore'
