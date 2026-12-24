import { ask } from '../ask.ts'
import { withGrant } from '../confirm-grants.ts'
import { BridgeError, rpc, type Card } from '../instances.ts'
import type { OpCtx } from '../ops.ts'
import type { UeProject } from '../types.ts'
import { t } from '../util.ts'
import { belongsTo } from './external.ts'
import { isOldBridge, SAFE_BRIDGE } from './old-bridge.ts'
import { ownerOf, unsavedOfOthers, userEdited } from './owners.ts'
import { packageOf } from './targets.ts'

/** Agent 要放弃、保存的包里有不是它改的（你手动改的、别的对话改的）：放弃了找不回来，存了会把改到一半的写进磁盘，先问你 */

/** 放弃改动收不回来：不是这个对话改的（别的对话的、你手动改的），和 UE 说里面混着你手动改的（force），先问你 */
export async function guardRevert(ctx: OpCtx, args: Record<string, unknown>) {
  if (ctx.actor.kind !== 'agent') return
  const { taskId } = ctx.actor
  const packages = (args.packages as string[]).map(packageOf)
  const others = packages.filter((x) => {
    const who = ownerOf(ctx.project, x)
    return who && who !== taskId
  })
  if (others.length && !args.force)
    throw new BridgeError(
      `没有放弃：这些是别的对话改的、还没保存，放弃了找不回来：${others.join('、')}。只放弃自己改的；确实要连它们一起放弃，带 force=true（会请用户确认）`,
    )
  // 没有主的：多半是你在编辑器里手动改的（面板重启过也认不出是谁改的），点名放弃也要先问；
  // 它改过、你又在网页上改过的也问：UE 把网页的改动算成面板改的，2.29 也不会拦
  if (args.force || packages.some((x) => ownerOf(ctx.project, x) !== taskId || userEdited(ctx.project, x)))
    await askDiscard(ctx, args, t('Agent 要放弃没保存的改动，里面可能有你手动改的'), packages)
}

/**
 * 占用只说明「这个对话碰过它」，同一个包里还有没有你手动改的，要靠 UE 说（2.29 起默认拒绝）。
 * 旧 UELink 分不出来、直接整包重新加载，所以选定进程后知道是旧的就再问一次；前面问过的（force）不重复问
 */
export async function guardOldRevert(ctx: OpCtx, card: Card, args: Record<string, unknown>) {
  if (ctx.actor.kind !== 'agent' || args.force || !isOldBridge(card)) return
  const why = t('这个编辑器里的 UELink 是 {old}，分不出里面有没有你手动改的，放弃会一起丢（{new} 起能分出来）。', {
    old: card.bridge || '?',
    new: SAFE_BRIDGE,
  })
  const packages = (args.packages as string[]).map(packageOf)
  await askDiscard(ctx, args, t('Agent 要放弃没保存的改动，里面可能有你手动改的'), packages, why)
}

async function askDiscard(ctx: OpCtx, args: Record<string, unknown>, title: string, packages: string[], why = '') {
  await ask(
    ctx,
    withGrant('discard', {
      title,
      detail: [packages.join('\n'), why, t('放弃后不能恢复。')].filter(Boolean).join('\n'),
    }),
  )
  // 问过了：UE 那边不用再按「里面有手动改的」拦一次
  args.force = true
}

/**
 * 保存别的对话改过、还没保存的包，和里面有你手动改的包：可能正改到一半。不直接拒绝：子对话改完没存就结束了，
 * 父对话收尾时要能存下来，所以问你一次，同意就按现在的样子存。放在真正发给 UE 之前，跳过编译（compile=false）的保存也挡得住
 */
export async function guardSave(ctx: OpCtx, card: Card, packages: string[]) {
  if (ctx.actor.kind !== 'agent') return
  const others = await unsavedOfOthers(ctx, card, packages)
  if (others.length)
    await ask(
      ctx,
      withGrant('save-others', {
        title: t('Agent 要保存另一个对话改过的资源'),
        detail: `${others.join('\n')}\n${t('这些是另一个对话改的、还没保存，可能只改到一半；同意就按现在的样子存盘。')}`,
      }),
    )
  const mixed = await withUserEdits(ctx, card, (x) => packages.includes(x) && !others.includes(x))
  if (!mixed.length) return
  await ask(
    ctx,
    withGrant('save-mixed', {
      title: t('Agent 要保存的资源里有你手动改的'),
      detail: `${mixed.join('\n')}\n${t('你改的还没保存，可能只改到一半；同意就连你改的一起存盘。')}`,
    }),
  )
}

/**
 * 删除、改名当场写盘，里面有你手动改了还没保存的：删了连撤回都找不回来（备份是磁盘上那份，没有你改的），
 * 改名会把改了一半的存进去。UE 只在回包里标一下、照样做，所以先问你
 */
export async function guardStruct(ctx: OpCtx, card: Card, op: string, packages: string[]) {
  if (ctx.actor.kind !== 'agent') return
  // 地图连它各自存成文件的 Actor 一起删、一起挪
  const mixed = await withUserEdits(ctx, card, (x) => packages.some((p) => p === x || belongsTo(x, p)))
  if (!mixed.length) return
  const del = op === 'asset.delete'
  await ask(
    ctx,
    withGrant(del ? 'discard' : 'save-mixed', {
      title: del ? t('Agent 要删除的资源里有你手动改的、还没保存') : t('Agent 要改名的资源里有你手动改的、还没保存'),
      detail: `${mixed.join('\n')}\n${
        del
          ? t('删除后撤回只能放回上次存盘的样子，你没保存的改动找不回来。')
          : t('改名会当场写盘，把你改的也一起存进去。')
      }`,
    }),
  )
}

/** 要动的包里，有你手动改的、还没保存的 */
async function withUserEdits(ctx: OpCtx, card: Card, mine: (pkg: string) => boolean): Promise<string[]> {
  const { items } = (await rpc(card, 'asset.dirty', { all: true })) as { items?: DirtyMark[] }
  return (items ?? []).filter((i) => mine(i.package) && hasUserEdits(ctx.project, i)).map((i) => i.package)
}

/** asset.dirty 里的一项；othersEdited 是 UELink 2.29 起才有的 */
type DirtyMark = { package: string; othersEdited?: boolean }

/** 没保存的这个包里有没有你手动改的：编辑器里改的由 UE 标出来（旧版标不出，只能照旧当没有），网页上改的面板自己记着 */
export const hasUserEdits = (p: UeProject, i: DirtyMark) => i.othersEdited === true || userEdited(p, i.package)
