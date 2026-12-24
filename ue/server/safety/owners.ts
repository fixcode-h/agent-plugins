import { BridgeError, rpc, type Card } from '../instances.ts'
import type { OpCtx } from '../ops.ts'
import type { UeProject } from '../types.ts'
import { t } from '../util.ts'
import { askStaleBefore } from './p4-flow.ts'
import { packageOf } from './targets.ts'

/**
 * 哪个对话改了哪个包、还没保存（键：项目 id + 包名）。多个子对话同时改同一个资源会在编辑器里互相覆盖，
 * 所以另一个对话改过、还没保存的包，后来的对话改它时直接报错，让它们自己协调（不排队：资源编辑很快，报错比等待好查）。
 * 「只保存 / 只放弃自己改的」（safety/save.ts）和收尾时的提醒（live-guard）也按它认
 */
const owners = new Map<string, string>()
const keyOf = (p: UeProject, pkg: string) => `${p.id}|${packageOf(pkg)}`

export const ownerOf = (p: UeProject, pkg: string) => owners.get(keyOf(p, pkg))
export const ownedBy = (ctx: OpCtx, pkg: string) =>
  ctx.actor.kind === 'agent' && ownerOf(ctx.project, pkg) === ctx.actor.taskId

/** 改之前占住：别的对话改过、还没保存的不让动 */
export async function claim(ctx: OpCtx, card: Card, pkg: string) {
  if (ctx.actor.kind !== 'agent' || !pkg.startsWith('/')) return
  const other = ownerOf(ctx.project, pkg)
  if (other && other !== ctx.actor.taskId) {
    const dirty = (await rpc(card, 'asset.dirty', {})) as { items?: { package: string }[] }
    if ((dirty.items ?? []).some((i) => i.package === pkg))
      throw new BridgeError(t('{pkg} 正被另一个对话修改、还没保存。等它保存或放弃改动后再改，不要绕过去', { pkg }))
  }
  // 这个对话第一次改它：没法合并的资源本地落后时先问（问过的不再问）
  if (other !== ctx.actor.taskId) await askStaleBefore(ctx, pkg)
  owners.set(keyOf(ctx.project, pkg), ctx.actor.taskId)
}

/**
 * 改完才知道动到了哪些包（Python、导入、连带改到的子蓝图和关卡）：记到这个对话名下。
 * 返回里面别的对话也改过、还没保存的：已经改了收不回来，只能告诉 Agent 和用户
 */
export function noteOwner(ctx: OpCtx, packages: string[]): string[] {
  if (ctx.actor.kind !== 'agent') return []
  const { taskId } = ctx.actor
  const clash = packages.filter((pkg) => {
    const other = ownerOf(ctx.project, pkg)
    return !!other && other !== taskId
  })
  for (const pkg of packages) owners.set(keyOf(ctx.project, pkg), taskId)
  return clash
}

/** 这个对话改过、还没保存或放弃的包（没再问 UE 是不是真的还没保存） */
export const ownedPackages = (p: UeProject, taskId: string) =>
  [...owners].flatMap(([k, who]) => (who === taskId && k.startsWith(`${p.id}|`) ? [k.slice(p.id.length + 1)] : []))

export function release(p: UeProject, packages: string[]) {
  for (const pkg of packages) owners.delete(keyOf(p, pkg))
}
