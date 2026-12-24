import { existsSync } from 'node:fs'
import { BridgeError } from '../instances.ts'
import { runOp, type OpCtx } from '../ops.ts'
import { p4EditFiles, p4Forget, p4RevertUnchanged, p4SavePlan } from '../p4-checkout.ts'
import { t } from '../util.ts'

/**
 * 资源页文件夹右键「修复重定向器」（设计稿「UE 插件优化与扩展」二 P1 资源整理）：先列出来给人看，确认后修。
 * 修复会改写并保存引用方、删掉重定向器文件，所以 P4 项目先把只读的文件签出进默认变更列表，
 * 修完把删掉的重定向器改成「标记删除」（不提交）。只做成页面按钮，不给 Agent（结果主要给人看，准入四问）。
 */
export interface RedirectorItem {
  path: string
  package: string
  file: string
  readOnly: boolean
  target?: string
  broken?: boolean
  /** dirty：编辑器里改了没保存（UELink 2.29）：引擎改写引用时会把那些修改一起存盘 */
  referencers: { package: string; file: string; readOnly: boolean; dirty?: boolean }[]
}
interface ListResult {
  path: string
  items: RedirectorItem[]
  total: number
  more?: boolean
}

interface FixResult {
  fixed?: { package: string; file: string }[]
  left?: { package: string; file: string }[]
  dirtied?: string[]
  /** 引擎当场写盘的引用方（UELink 2.29） */
  written?: string[]
  note?: string
}

export async function listRedirectors(ctx: OpCtx, folder: string) {
  return (await runOp(ctx, 'asset.redirectors', { path: folder }, 120000)) as unknown as ListResult
}

export async function fixRedirectors(ctx: OpCtx, folder: string) {
  const p = ctx.project
  const list = await listRedirectors(ctx, folder)
  if (!list.items.length) return { fixed: [], left: [], note: t('这个文件夹下没有重定向器') }
  if (list.more) throw new BridgeError(t('重定向器太多（{n} 个），选更小的文件夹分批修', { n: list.total }))

  // P4：要改写的引用方和要删的重定向器先签出（签出后才可写，引擎才能保存、删除）；可写但没签出的也问 P4，免得改动不进变更列表
  let opened: string[] = []
  if (p.vcs === 'p4') {
    const files = new Set(list.items.flatMap((i) => [i.file, ...i.referencers.map((r) => r.file)]))
    const plan = await p4SavePlan(p.root, [...files].filter(existsSync))
    const err = plan.error || (await p4EditFiles(p.root, plan.edit))
    if (err) throw new BridgeError(t('P4 签出失败，没有修复：{msg}', { msg: err }))
    opened = plan.edit
  }

  let res: FixResult
  try {
    res = (await runOp(ctx, 'asset.redirectors', { path: folder, fix: true }, 300000)) as FixResult
  } catch (e) {
    if (p.vcs === 'p4') await afterFailure(p.root, list, opened, e as BridgeError)
    throw e
  }

  // P4：已经从磁盘删掉的重定向器标记删除，签出了没改到的退回去，都留在默认变更列表里等你提交
  let p4Note = ''
  if (p.vcs === 'p4') {
    const err = await register(p.root, list, opened, res)
    p4Note = err
      ? t('重定向器已经修好，但 P4 里没登记全：{msg}', { msg: err })
      : t('改过的文件和删掉的重定向器都在 P4 默认变更列表里，确认后自己提交')
  }
  return { ...res, ...(p4Note && { p4: p4Note }) }
}

/** 磁盘上变了的在 P4 里登记，签出了没改到的退回去；返回没登记上的原因 */
async function register(root: string, list: ListResult, opened: string[], res: FixResult): Promise<string> {
  const gone = list.items.map((i) => i.file).filter((f) => !existsSync(f))
  const extra = (res.written ?? []).filter((f) => existsSync(f) && !opened.includes(f))
  const plan = extra.length ? await p4SavePlan(root, extra) : undefined
  const err = [await p4Forget(root, gone), plan?.error, plan && (await p4EditFiles(root, plan.edit))]
  await p4RevertUnchanged(root, opened.filter(existsSync))
  return err.filter(Boolean).join('；')
}

/**
 * 没修成：以前签出的就留在变更列表里，几十个没改动的文件别人那边看着是被占用的。UE 明确说了没成（正在 PIE……）的退回去，
 * 做了一半的照样登记；没等到回复的不退：UE 缓过来照样会改写它们，退了变回只读，它就存不进去了
 */
async function afterFailure(root: string, list: ListResult, opened: string[], e: BridgeError) {
  if (!e.noReply) {
    const err = await register(root, list, opened, (e.body ?? {}) as FixResult).catch((x: Error) => x.message)
    if (err) e.message += `\n${t('P4 里没登记全：{msg}', { msg: err })}`
  } else if (opened.length)
    e.message += `\n${t('不知道有没有修完，这 {n} 个签出的文件留在 P4 默认变更列表里没有退：{list}。等 UE 恢复后看一眼，没改动的自己还原（Revert Unchanged）', { n: opened.length, list: opened.slice(0, 20).join('、') + (opened.length > 20 ? ' …' : '') })}`
}
