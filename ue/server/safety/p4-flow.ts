import { existsSync } from 'node:fs'
import path from 'node:path'
import { ask } from '../ask.ts'
import { packageToDisk } from '../asset-query.ts'
import { readReport } from '../batch/undo.ts'
import { withGrant } from '../confirm-grants.ts'
import { BridgeError, olderVersion, rpc, type Card } from '../instances.ts'
import { isBatchArgs, runAsJob, waitJob } from '../long-ops.ts'
import type { OpCtx } from '../ops.ts'
import {
  gameFileOf,
  p4AddFiles,
  p4EditFiles,
  p4Forget,
  p4Moved,
  p4RevertUnchanged,
  p4SavePlan,
  type P4Stale,
} from '../p4-checkout.ts'
import { t } from '../util.ts'
import { backupBefore, markOf, sameAs, sealBackup, settleFailedBackup, trimBackup, type Mark } from './backup.ts'
import { externalFiles } from './external.ts'
import { itemPaths, packageOf } from './targets.ts'

/**
 * 会写盘的操作（保存、删除、改名）前后要做的：P4 签出和登记、落后的先问、写盘前留备份。
 * 引擎里的改名、修重定向器、删除都是当场写盘的，不像改属性那样要保存才落盘——以前当成「只改内存」，
 * P4 项目里只读的引用方存不进去、删掉的文件在变更列表里还是「改动」（体检 A4 / M6）
 */

// 会话：每个对话问过「本地版本落后」的资源文件，同一个只问一次（插件重启后最多再问一次）
const staleAsked = new Set<string>()
/** 卡片上最多列几个 */
const STALE_LINES = 20

/**
 * 没法合并的资源本地版本落后时，改之前先请用户确认（用户 2026-11-23 定）：代码文件不管远端，资源改完再更新只能丢掉一边。
 * 同意就不更新、直接改；拒绝就这次不改，用户在 P4 里更新后再让 Agent 改。只问 Agent 的改动，你在网页上自己改不拦
 */
export async function askStale(ctx: OpCtx, stale: P4Stale[]) {
  const actor = ctx.actor
  if (actor.kind !== 'agent') return
  const fresh = stale.filter((s) => !staleAsked.has(`${actor.taskId}|${s.file}`))
  if (!fresh.length) return
  // 一次改几百个时全列出来，卡片长得看不到下面的按钮
  const lines = fresh.slice(0, STALE_LINES).map((s) =>
    t('{file}：本地 #{have}，P4 上最新 #{head}', {
      file: path.relative(ctx.project.root, s.file),
      have: s.have,
      head: s.head,
    }),
  )
  if (fresh.length > STALE_LINES) lines.push(t('共 {n} 个，只列前 {m} 个', { n: fresh.length, m: STALE_LINES }))
  await ask(
    ctx,
    withGrant('p4-stale', {
      title: t('要改的资源本地版本落后（资源没法合并）'),
      detail: `${lines.join('\n')}\n${t('同意：不更新，直接签出修改（之后提交会和 P4 上的新版本冲突）。拒绝：这次先不改，在 P4 里更新这几个资源后再让 Agent 改。')}`,
    }),
  )
  // 同意了才记住；拒绝（ask 抛错）时下次改还问
  for (const s of fresh) staleAsked.add(`${actor.taskId}|${s.file}`)
}

/** P4 里打开这些文件，落后的先问；返回写完以后要 add 的 */
async function openFiles(ctx: OpCtx, files: string[]): Promise<{ edited: string[]; add: string[] }> {
  if (ctx.project.vcs !== 'p4' || !files.length) return { edited: [], add: [] }
  // 磁盘上已有的不论只不只读都问 P4（见 p4-checkout.ts）：可写但没打开的文件以前被跳过，改动不进任何变更列表
  const plan = await p4SavePlan(ctx.project.root, files)
  if (plan.error) throw new BridgeError(t('P4 签出失败：{msg}', { msg: plan.error }))
  // 改之前没问到的（Python、批量这类不经过占用的改法）保存前补问一次
  await askStale(ctx, plan.stale)
  const bad = await p4EditFiles(ctx.project.root, plan.edit)
  if (bad) throw new BridgeError(t('P4 签出失败：{msg}', { msg: bad }))
  return { edited: plan.edit, add: plan.add }
}

const vcsResult = (verb: string, files: string[], error: string) =>
  files.length || error ? { ok: !error, verb, files, ...(error && { error }) } : undefined

export interface SavePlan {
  add: string[]
  backup?: string
  backupNote?: string
}

const backupNote = (b: { error?: string; tooBig?: string[] }) =>
  b.error
    ? t('保存前没备份成：{msg}', { msg: b.error })
    : b.tooBig?.length
      ? t('这几个太大没有备份：{list}', { list: b.tooBig.join('、') })
      : undefined

/** 保存前：找到要写的文件，备份，P4 项目先签出（进默认变更列表，不提交；git / svn 不用签出） */
export async function beforeSave(ctx: OpCtx, card: Card, packages: string[]): Promise<SavePlan> {
  const p = ctx.project
  // all：用户手动改的、Python 改的也要找得到文件（UELink 2.29 起认，旧版忽略）
  const dirty = (await rpc(card, 'asset.dirty', { all: true })) as {
    items?: { package: string; file: string; isNew?: boolean }[]
  }
  const mine = (dirty.items ?? []).filter((i) => packages.includes(i.package))
  // 旧 UELink 不列的包按 /Game 路径找文件，不能因为没列出来就不签出（体检 M4）
  for (const pkg of packages.filter((x) => !mine.some((i) => i.package === x))) {
    const file = gameFileOf(p.root, pkg, existsSync)
    if (file) mine.push({ package: pkg, file })
  }
  const opened = await openFiles(
    ctx,
    mine.filter((i) => !i.isNew).map((i) => i.file),
  )
  const b = await backupBefore(p, 'save', mine)
  const added = p.vcs === 'p4' ? mine.filter((i) => i.isNew).map((i) => i.file) : []
  return { add: [...added, ...opened.add], backup: b.dir, backupNote: backupNote(b) }
}

/** 比是不是同一个文件用：UE 回的路径在 Windows 上斜杠、大小写可能和这边拼的不一样 */
const fileKey = (f: string) => (process.platform === 'win32' ? path.resolve(f).toLowerCase() : path.resolve(f))
const among = (list: unknown) => {
  const set = new Set((Array.isArray(list) ? list : []).map((f) => fileKey(String(f))))
  return (f: string) => set.has(fileKey(f))
}

/** 保存后：新文件进 P4，备份只留真动过的那几个。res 是 UE 的回包（有的没存成也走这里） */
export async function afterSave(ctx: OpCtx, plan: SavePlan, res: Record<string, unknown>) {
  const wrote = among(res.saved)
  // 世界分区里删掉的 Actor 是一个个文件，保存时引擎把它们删了：不在 saved 里，以前封口时丢掉了它们的备份，撤回保存 Actor 回不来
  const removed = among(res.removed)
  if (ctx.project.vcs === 'p4') {
    const add = plan.add.filter(wrote)
    const gone = (Array.isArray(res.removed) ? res.removed : []).map(String)
    const why = [await p4AddFiles(ctx.project.root, add), await p4Forget(ctx.project.root, gone)].filter(Boolean)
    res.vcs = vcsResult('add', add, why.join('；'))
  }
  if (plan.backupNote) res.backupNote = plan.backupNote
  return plan.backup && (await sealBackup(plan.backup, (f) => wrote(f.file) || removed(f.file)))
    ? plan.backup
    : undefined
}

/** 改名、删除一个资源时 UE 回的（UELink 2.29；旧版没有这些字段） */
interface StructResult {
  readOnlyFiles?: string[]
  referencerFiles?: string[]
  dirtyReferencers?: string[]
  brokenReferencers?: string[]
  blocked?: boolean
  file?: string
  oldFile?: string
  written?: string[]
}

interface PackageFile {
  package: string
  file: string
}

export interface StructPlan {
  op: string
  /** 这次签出的 */
  edited: string[]
  /** 每个资源原来的文件和（改名）新的位置；actors 是 Actor 各自存成文件的关卡，引擎会一起动的那些文件（external.ts） */
  items: { package: string; file?: string; to?: string; actors: PackageFile[] }[]
  /** 动手之前这些文件的样子：UE 说没做成时，靠它认出是不是其实动过 */
  marks: Map<string, Mark | undefined>
  /** 能还原的备份；一点都没动、或没有能还原的时会去掉 */
  backup?: string
  backupNote?: string
}

/** 演练一遍最多等多久：大批量的先演练再签出会等很久，太多就让它分批 */
const DRY_WAIT_MS = 100000

const structOps = ['asset.delete', 'asset.rename']
export const writesAtOnce = (op: string, args: Record<string, unknown>) => structOps.includes(op) && !args.dryRun

const fileOf = (root: string, pkg: string) =>
  gameFileOf(root, pkg, existsSync) ??
  (packageToDisk(root, pkg) && existsSync(packageToDisk(root, pkg)) ? packageToDisk(root, pkg) : undefined)

/** 先演练一遍，问出会写到哪些文件（引用方要跟着改写） */
async function preview(card: Card, op: string, args: Record<string, unknown>): Promise<StructResult[]> {
  const dry = { ...args, dryRun: true }
  if (!isBatchArgs(args)) return [(await rpc(card, op, dry, 120000)) as StructResult]
  const end = Date.now() + DRY_WAIT_MS
  let r = await runAsJob(card, op, dry, 120000)
  while (!r.done) {
    const id = String(r.res.job)
    if (Date.now() > end) {
      await rpc(card, 'job.stop', { id }).catch(() => undefined)
      throw new BridgeError(
        [
          t('没有执行：这一批太多，{s} 秒还没算完要签出哪些引用方，分成几批再来', { s: DRY_WAIT_MS / 1000 }),
          r.res.stuck,
        ]
          .filter(Boolean)
          .join('\n'),
      )
    }
    r = await waitJob(card, id)
  }
  return stepResults(r.res)
}

async function stepResults(res: Record<string, unknown>): Promise<StructResult[]> {
  if (!res.batch) return [res as StructResult]
  const steps = (await readReport(res.report))?.steps ?? []
  return steps.filter((s) => s.state === 'ok' && s.phase !== 'undo' && s.result).map((s) => s.result as StructResult)
}

/** 改名、删除前：P4 项目把它自己（关卡连它的 Actor 文件）和要跟着改写的引用方签出；删除另外留备份（撤回用） */
export async function beforeStruct(
  ctx: OpCtx,
  card: Card,
  op: string,
  args: Record<string, unknown>,
): Promise<StructPlan> {
  const { root, vcs } = ctx.project
  const list = isBatchArgs(args)
    ? Array.isArray(args.items)
      ? (args.items as Record<string, unknown>[])
      : itemPaths(args).map((x) => ({ path: x }))
    : [args]
  const items: StructPlan['items'] = []
  for (const i of list) {
    const pkg = packageOf(i.path)
    const to = op === 'asset.rename' ? packageOf((i as { to?: unknown }).to ?? args.to) : undefined
    const file = fileOf(root, pkg)
    items.push({ package: pkg, file, ...(to && { to }), actors: file ? await externalFiles(pkg, file) : [] })
  }
  const plan: StructPlan = { op, edited: [], items, marks: new Map() }
  const own = items.flatMap((i) => (i.file ? [{ package: i.package, file: i.file }, ...i.actors] : []))
  if (vcs === 'p4') {
    const seen = olderVersion(card.bridge || '0.0.0', '2.29.0') ? [] : await preview(card, op, args)
    // 演练已经说做不了（有引用方、引用方没保存、编不过）：不签出，让真做的那次把原因报出来。
    // 样子和备份照样留：演练之后你把引用方存了，真做的那次就能做成。
    // 跳过演练的一批（dryRunFirst=false）里做得了的照做，拦下的只是其中几个，签出不能省
    const blocked = seen.some((r) => r.blocked || r.dirtyReferencers?.length || r.brokenReferencers?.length)
    if (!blocked || (isBatchArgs(args) && args.dryRunFirst === false)) {
      const files = new Set([
        ...own.map((i) => i.file),
        ...seen.flatMap((r) => [...(r.readOnlyFiles ?? []), ...(r.referencerFiles ?? [])]),
      ])
      plan.edited = (await openFiles(ctx, [...files].filter(existsSync))).edited
    }
  }
  const targets = items.flatMap((i) => (i.to ? [packageToDisk(root, i.to)].filter(Boolean) : []))
  for (const f of [...own.map((i) => i.file), ...plan.edited, ...targets]) plan.marks.set(f, await markOf(f))
  if (op === 'asset.delete') {
    const b = await backupBefore(ctx.project, 'delete', own)
    plan.backup = b.dir
    plan.backupNote = await notWhole(plan, b.tooBig ?? [])
    plan.backupNote ??= backupNote(b)
  }
  return plan
}

/** 关卡和它的 Actor 文件里漏备份了任何一个：整张图都不给撤回，免得放回来一张缺 Actor 的图还说还原成功 */
async function notWhole(plan: StructPlan, tooBig: string[]): Promise<string | undefined> {
  const parts = (i: StructPlan['items'][number]) => [i.package, ...i.actors.map((a) => a.package)]
  const maps = plan.items.filter((i) => i.actors.length && parts(i).some((x) => tooBig.includes(x)))
  if (!maps.length) return undefined
  const all = new Set(maps.flatMap(parts))
  if (plan.backup) await trimBackup(plan.backup, all)
  const others = backupNote({ tooBig: tooBig.filter((x) => !all.has(x)) })
  const why = t(
    '{list} 连同它的 Actor 文件超过了备份的总大小上限，没有备份全，撤回会缺 Actor，所以不能撤回：用版本管理还原',
    { list: maps.map((i) => i.package).join('、') },
  )
  return others ? `${why}\n${others}` : why
}

/** 做完（或做了一半）：磁盘上没了的、挪了的、新写的在 P4 里登记；签出了没改到的退回去。返回能撤回的备份 */
export async function afterStruct(ctx: OpCtx, op: string, plan: StructPlan, res: Record<string, unknown>) {
  if (ctx.project.vcs === 'p4') await registerStruct(ctx, op, plan, res)
  if (plan.backupNote) res.backupNote = plan.backupNote
  const gone = plan.backup && (await sealBackup(plan.backup, (f) => !existsSync(f.file)))
  if (!gone) plan.backup = undefined
  return plan.backup
}

async function registerStruct(ctx: OpCtx, op: string, plan: StructPlan, res: Record<string, unknown>) {
  const { root } = ctx.project
  const results = await stepResults(res)
  const gone = plan.items.flatMap((i) => (i.file && !existsSync(i.file) ? [{ ...i, file: i.file }] : []))
  const moves = gone.flatMap((i) => {
    const to = i.to && fileOf(root, i.to)
    return to ? [{ from: i.file, to }] : []
  })
  const dropped = [
    ...gone.filter((i) => !moves.some((m) => m.from === i.file)).map((i) => i.file),
    // Actor 的文件名是按所在的图算出来的，改名后换了一批新名字、对不上哪个是哪个：旧的登记删除，新的登记新增
    ...plan.items.flatMap((i) => i.actors.map((a) => a.file).filter((f) => !existsSync(f))),
  ]
  const why = [await p4Moved(root, moves), await p4Forget(root, dropped)]
  // 引擎当场写了的：留着重定向器时新位置是个新文件，要 add；引用方有漏签出的补上
  const wrote = new Set(
    results.flatMap((r) => [...(r.written ?? []), ...(op === 'asset.rename' && r.file ? [r.file] : [])]),
  )
  for (const i of plan.items) {
    const file = i.to && fileOf(root, i.to)
    if (!i.to || !file) continue
    wrote.add(file)
    // 旧 UELink 不回 written，新的 Actor 文件自己去找
    for (const a of await externalFiles(i.to, file)) wrote.add(a.file)
  }
  const moved = among(moves.map((m) => m.to))
  const rest = [...wrote].filter((f) => existsSync(f) && !moved(f))
  if (rest.length) {
    const p = await p4SavePlan(root, rest)
    why.push(p.error ?? '', (await p4EditFiles(root, p.edit)) ?? '', await p4AddFiles(root, p.add))
  }
  await p4RevertUnchanged(root, plan.edited.filter(existsSync))
  const files = [...dropped, ...moves.map((m) => m.to), ...rest]
  res.vcs = vcsResult(op === 'asset.delete' ? 'delete' : 'move', files, why.filter(Boolean).join('；'))
}

/**
 * UE 没回成功。told 和返回的意思同 settleFailedBackup（backup.ts）：
 * 明确说没做成的，按动手前记的样子核对，动过的（touched）在 P4 里照样登记、备份封口，一点没动才退签出、删备份、返回 null；
 * 没等到回复的，签出和备份都留着——UE 缓过来照样会做，退了签出文件变回只读，它做到一半就写不进去了。
 * 留没留下能还原的看 plan.backup
 */
export async function cancelStruct(
  ctx: OpCtx,
  plan: StructPlan,
  told: boolean,
): Promise<{ touched: string[]; unsure: boolean } | null> {
  if (!told) {
    if (plan.backup && !(await settleFailedBackup(plan.backup, false))) plan.backup = undefined
    return { touched: [], unsure: true }
  }
  const touched: string[] = []
  for (const [f, mark] of plan.marks) if (!(await sameAs(f, mark))) touched.push(f)
  if (touched.length && ctx.project.vcs === 'p4') await registerStruct(ctx, plan.op, plan, {}).catch(() => undefined)
  else if (ctx.project.vcs === 'p4')
    await p4RevertUnchanged(ctx.project.root, plan.edited.filter(existsSync)).catch(() => undefined)
  const changed = among(touched)
  const kept = plan.backup && (await sealBackup(plan.backup, (f) => changed(f.file)).catch(() => false))
  if (!kept) plan.backup = undefined
  return touched.length ? { touched, unsure: false } : null
}
