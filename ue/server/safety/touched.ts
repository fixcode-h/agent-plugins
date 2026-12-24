import type { HistoryItem } from '../types.ts'
import { isRuntimePath, itemPaths, packageOf, targetKind } from './targets.ts'

/** 一次改动动到了哪些包、算不算运行时改动：占用、保存范围、收尾提醒共用。纯函数，单测直接跑 */

/** 这次写操作动到的资源包：参数里的目标，加上 UE 回的连带弄脏、新建、导入、改名后的 */
export function touchedPackages(op: string, args: Record<string, unknown>, res: Record<string, unknown>): string[] {
  const out = new Set<string>()
  const add = (v: unknown) => {
    const p = typeof v === 'string' ? v : v && typeof v === 'object' ? pathIn(v as Record<string, unknown>) : ''
    if (p.startsWith('/') && !isRuntimePath(p)) out.add(packageOf(p))
  }
  for (const p of itemPaths(args)) add(p)
  add(args.path)
  // 复制、改名：新的那个才是接着要保存的
  add(args.to)
  if (Array.isArray(args.items)) for (const i of args.items) add((i as { to?: unknown })?.to)
  add(res.package)
  add(res.path)
  for (const key of ['dirtied', 'changed', 'created', 'objects', 'items'])
    if (Array.isArray(res[key])) for (const v of res[key] as unknown[]) add(v)
  // 导入的结果：items: [{file, objects: [资源路径]}]
  if (op === 'asset.import' && Array.isArray(res.items))
    for (const i of res.items as { objects?: unknown[] }[]) for (const o of i.objects ?? []) add(o)
  return [...out]
}

const pathIn = (o: Record<string, unknown>) =>
  typeof o.package === 'string' ? o.package : typeof o.path === 'string' ? o.path : ''

/**
 * 运行时改动：改的是正在运行的游戏或编辑器状态，停了就没，留着会让后面的结论不准。
 * 资源改动（撤回走编辑器事务，或保存前的备份）不算：以前一起列进「运行时改动没撤回」，
 * Agent 照做就把刚改好、存好的资源撤掉（体检 P13）
 */
export function isRuntimeChange(it: Pick<HistoryItem, 'undo'>): boolean {
  const u = it.undo
  if (!u || u.op.startsWith('asset.') || u.op === RESTORE_OP) return false
  return u.op !== 'set' || targetKind(u.args) !== 'asset'
}

/** 操作记录里「还原到保存前」的撤回：不发给 UE，由 safety/backup.ts 用备份的文件盖回去 */
export const RESTORE_OP = 'backup.restore'
