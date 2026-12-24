import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileAt } from '@panel/server/exec/vcs-history'
import { BridgeError } from '../instances.ts'
import { recordRestore } from '../safety/restore.ts'
import { checkReload, swapFiles, swapReport, unsavedIn } from '../safety/swap.ts'
import type { UeProject } from '../types.ts'
import { t } from '../util.ts'
import { assetFile } from './snapshot.ts'

/**
 * 「还原到这一版」（设计稿「UE资源版本差异-修复与强化」3.3）：只有你在页面上点（不做成 Agent 工具）。
 * 用那一版的字节换掉本地文件，编辑器开着就让它从磁盘重新加载这个资源；编辑器不肯（正在 PIE……）就换回来，
 * 说没有还原（safety/swap.ts，和撤回保存同一套；P4 的签出、登记也在那里，进默认变更列表，不提交）。
 * 编辑器里这个资源有没保存的改动时先回 dirty，网页确认后带 force 再来（还原会丢掉它们）
 */
export async function restoreAsset(
  project: UeProject,
  pkg: string,
  rev: string,
  force: boolean,
): Promise<{ dirty: true } | ({ restored: string } & ReturnType<typeof swapReport>)> {
  const file = await assetFile(project.root, pkg)
  const rel = path.relative(project.root, file).replaceAll('\\', '/')
  const target = { package: pkg, file }
  const cards = await checkReload(project, [target], true)
  if (!force) for (const card of cards) if ((await unsavedIn(card, [target])).length) return { dirty: true }
  const data = await fileAt(project.root, rel, rev)
  if (!data) throw new BridgeError(t('{rev} 里没有这个资源文件，不能还原到这一版', { rev }))
  const r = await swapFiles(project, cards, [{ ...target, put: (tmp) => writeFile(tmp, data) }])
  // 本机存过、还没提交的内容被换掉了，版本管理里找不回来：记一条，操作记录里能换回来
  await recordRestore({ project, actor: { kind: 'user' } }, `${pkg} ← ${rev}`, r)
  return { restored: rel, ...swapReport(r) }
}
