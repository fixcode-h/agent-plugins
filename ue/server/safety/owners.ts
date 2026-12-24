import { existsSync } from 'node:fs'
import { BridgeError, rpc, type Card } from '../instances.ts'
import type { OpCtx } from '../ops.ts'
import { gameFileOf, p4SavePlan } from '../p4-checkout.ts'
import type { UeProject } from '../types.ts'
import { t } from '../util.ts'
import { askStale } from './p4-flow.ts'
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

/**
 * 你在 UE 页上改过、还没保存的包。同一个包 Agent 也改过时，占用在它名下，UE 又把网页的改动算成面板改的
 * （othersEdited 标不出来），只有这里分得出：不记的话，Agent 放弃、保存自己的改动时会把你的一起丢掉、存掉，一句都不问
 */
const byUser = new Set<string>()
export const userEdited = (p: UeProject, pkg: string) => byUser.has(keyOf(p, pkg))

/** 一次正在做的写操作占着哪些包 */
export interface Work {
  who: string
  keys: Set<string>
  /** 交给 UE 当作业接着做的：最多占到这时候。对话不再来取结果也不会一直占着 */
  until?: number
}

/**
 * 正在改、还没改完的。只看「谁名下 + UE 里没保存」会漏：改完之前包还不脏，两个对话同时改同一个包时都查不到对方，
 * 一起占住、互相覆盖
 */
const working = new Set<Work>()

function busyNow(ctx: OpCtx, packages: string[]): string[] {
  const { actor, project } = ctx
  if (actor.kind !== 'agent') return []
  for (const w of working) if (w.until && w.until < Date.now()) working.delete(w)
  const others = [...working].filter((w) => w.who !== actor.taskId)
  return packages.filter((x) => others.some((w) => w.keys.has(keyOf(project, x))))
}

const refuseBusy = (busy: string[]) =>
  new BridgeError(
    t('{pkg} 正被另一个对话修改、还没保存。等它保存或放弃改动后再改，不要绕过去', {
      pkg: busy.slice(0, 10).join('、') + (busy.length > 10 ? ` …（${busy.length}）` : ''),
    }),
  )

/** 开始改之前先登记（同步做完，中间不能有 await，不然两个对话还是会同时进来）；做完、没做成都要 endWork */
export function startWork(ctx: OpCtx, packages: string[]): Work {
  const busy = busyNow(ctx, packages)
  if (busy.length) throw refuseBusy(busy)
  const keys = new Set(packages.filter((x) => x.startsWith('/')).map((x) => keyOf(ctx.project, x)))
  const w: Work = { who: ctx.actor.kind === 'agent' ? ctx.actor.taskId : '', keys }
  // 你在网页上改的不登记：对话之间才要互相让
  if (w.who && keys.size) working.add(w)
  return w
}

export const endWork = (w: Work) => void working.delete(w)

const dirtyNames = async (card: Card) => {
  const r = (await rpc(card, 'asset.dirty', {})) as { items?: { package: string }[] }
  return new Set((r.items ?? []).map((i) => i.package))
}

/** 这几个包里，别的对话正在改的，和改过、编辑器里现在还没保存的 */
export async function unsavedOfOthers(ctx: OpCtx, card: Card, packages: string[]): Promise<string[]> {
  const { actor, project } = ctx
  if (actor.kind !== 'agent') return []
  const busy = busyNow(ctx, packages)
  const theirs = packages.filter((x) => ![undefined, actor.taskId].includes(ownerOf(project, x)))
  if (theirs.every((x) => busy.includes(x))) return busy
  const now = await dirtyNames(card)
  return packages.filter((x) => busy.includes(x) || (theirs.includes(x) && now.has(packageOf(x))))
}

/** 你在编辑器里自己存过、放弃过的，面板不知道：Agent 又要改它时核对一遍，已经不脏的记号不算数了 */
async function dropStaleMarks(p: UeProject, card: Card, packages: string[]) {
  const marked = packages.filter((x) => userEdited(p, x))
  if (!marked.length) return
  const now = await dirtyNames(card)
  for (const x of marked) if (!now.has(packageOf(x))) byUser.delete(keyOf(p, x))
}

/**
 * 改之前占住这些包：别的对话改过、还没保存的不让动；本地版本落后、又没法合并的先问。
 * 整批一起查：以前一个包问一次 UE、一次 P4，选几百个资源的批量要先等几百次查询，落后的还各弹一张卡。
 * 返回这次新占的（原来不是这个对话的）：没改成时要放开（safety/write-op.ts），不然用户改了一半的包从此算这个对话改的，
 * 会被不写 packages 的保存存进去、被放弃改动不问就丢掉
 */
export async function claimAll(ctx: OpCtx, card: Card, packages: string[]): Promise<string[]> {
  const { actor, project } = ctx
  if (actor.kind !== 'agent') return []
  const fresh = [...new Set(packages)].filter((x) => x.startsWith('/') && ownerOf(project, x) !== actor.taskId)
  const busy = await unsavedOfOthers(ctx, card, fresh)
  if (busy.length) throw refuseBusy(busy)
  await dropStaleMarks(project, card, packages)
  await askStaleFirst(ctx, fresh)
  for (const pkg of fresh) owners.set(keyOf(project, pkg), actor.taskId)
  return fresh
}

/** 这个对话第一次改的：没法合并的资源本地落后时先问，整批合成一张卡（问过的不再问） */
async function askStaleFirst(ctx: OpCtx, packages: string[]) {
  const { root, vcs } = ctx.project
  if (vcs !== 'p4') return
  const files = packages.flatMap((x) => gameFileOf(root, x, existsSync) ?? [])
  if (!files.length) return
  const { stale } = await p4SavePlan(root, files)
  if (stale.length) await askStale(ctx, stale)
}

/**
 * 改完才知道动到了哪些包（Python、导入、连带改到的子蓝图和关卡）：记到这个对话名下。
 * 返回里面别的对话也改过、还没保存的：已经改了收不回来，只能告诉 Agent 和用户
 */
export function noteOwner(ctx: OpCtx, packages: string[]): string[] {
  if (ctx.actor.kind !== 'agent') {
    for (const pkg of packages) byUser.add(keyOf(ctx.project, pkg))
    return []
  }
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

/** 存了、放弃了、删了：编辑器里没有没保存的改动了，谁改过都不用再记 */
export function release(p: UeProject, packages: string[]) {
  for (const pkg of packages) {
    owners.delete(keyOf(p, pkg))
    byUser.delete(keyOf(p, pkg))
  }
}

/** 占住了却没改成的放开。中途被别的对话记走的（它的 Python 改到了同一个包）不能动，不然那边的改动就没有主了 */
export function unclaim(ctx: OpCtx, packages: string[]) {
  for (const pkg of packages) if (ownedBy(ctx, pkg)) owners.delete(keyOf(ctx.project, pkg))
}
