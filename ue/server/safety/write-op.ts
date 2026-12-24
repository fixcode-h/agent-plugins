import { existsSync } from 'node:fs'
import path from 'node:path'
import { batchUndo, readReport } from '../batch/undo.ts'
import { record } from '../history.ts'
import { BridgeError, rpc, type Card } from '../instances.ts'
import { isBatchArgs, keepJob, runAsJob } from '../long-ops.ts'
import { describe } from '../op-describe.ts'
import type { Kind } from '../op-kind.ts'
import { undoOf } from '../op-undo.ts'
import type { OpCtx } from '../ops.ts'
import { runPython } from '../python-run.ts'
import type { HistoryItem } from '../types.ts'
import { followJob } from '../uekit/follow.ts'
import { t } from '../util.ts'
import { readBackup, settleFailedBackup } from './backup.ts'
import { isOldBridge, oldEditNote, withDirtyDiff } from './old-bridge.ts'
import { guardSave, guardStruct } from './others.ts'
import { claimAll, endWork, noteOwner, release, startWork, unclaim, type Work } from './owners.ts'
import {
  afterSave,
  afterStruct,
  beforeSave,
  beforeStruct,
  cancelStruct,
  writesAtOnce,
  type SavePlan,
  type StructPlan,
} from './p4-flow.ts'
import { itemPaths, packageOf } from './targets.ts'
import { touchedBySteps, touchedPackages } from './touched.ts'
import { isAlreadyUndone, unsavedNote, unsavedPackages } from './undo-result.ts'

/**
 * 会改东西的操作（ops.ts 的 runOp 查过权限、选好进程之后交到这里）：占住要改的包，写盘的先签出、备份，发给 UE，
 * 做完登记进 P4、记占用和操作记录。作业晚到的结果也走同一套收尾
 */

type Res = Record<string, unknown>

/** 一次写操作从头到尾要用的东西 */
interface Write {
  ctx: OpCtx
  card: Card
  op: string
  args: Res
  kind: Kind
  world: string
  /** 这次新占住的包：UE 明确说没做成时放开 */
  fresh: string[]
  /** 做完之前别的对话不能改这几个 */
  work: Work
  save?: SavePlan
  struct?: StructPlan
  /** UE 已经做完，正在收尾：这之后的错误是面板登记出的，不能当成 UE 没做 */
  finishing?: boolean
}

/** 会改东西的请求：过了时限 UE 就不再执行，超时也不叫人直接重试（instances.ts 的 rpc） */
const WRITE = { write: true }

/** 交给 UE 当作业接着做的，最多替它占多久：对话可能不再来取结果，不能让别的对话一直改不了 */
const JOB_HOLD_MS = 600000

export async function writeOp(
  ctx: OpCtx,
  card: Card,
  op: string,
  args: Res,
  timeoutMs: number,
  o: { kind: Kind; world: string; job: boolean },
): Promise<Res> {
  if (op === 'asset.save' || op === 'asset.revert') args.packages = (args.packages as string[]).map(packageOf)
  const targets = claimTargets(op, o.kind, args)
  const work = startWork(ctx, targets)
  try {
    const fresh = await claimAll(ctx, card, targets)
    return await carryOut({ ctx, card, op, args, kind: o.kind, world: o.world, fresh, work }, timeoutMs, o.job)
  } finally {
    // 还在 UE 里接着做的（下面的 keepJob）等它收尾时再放
    if (!work.until) endWork(work)
  }
}

async function carryOut(w: Write, timeoutMs: number, job: boolean): Promise<Res> {
  const { ctx, card, op, args, work } = w
  try {
    if (op === 'asset.save') {
      await guardSave(ctx, card, args.packages as string[])
      w.save = await beforeSave(ctx, card, args.packages as string[])
    }
    if (writesAtOnce(op, args)) {
      await guardStruct(ctx, card, op, claimTargets(op, w.kind, args))
      w.struct = await beforeStruct(ctx, card, op, args)
    }
  } catch (e) {
    // 签出失败、你拒绝了：还没发给 UE
    unclaim(ctx, w.fresh)
    throw e
  }
  let res: Res
  try {
    if (job && op !== 'python' && op !== 'lua.gm') {
      const r = await runAsJob(card, op, args, timeoutMs, true)
      if (!r.done) {
        work.until = Date.now() + JOB_HOLD_MS
        keepJob(ctx.project.id, String(r.res.job), {
          card,
          finish: (x) => finish(w, x).finally(() => endWork(work)),
          fail: (e) => fail(w, e).finally(() => endWork(work)),
        })
        return { ...r.res, instance: { pid: card.pid, kind: card.kind } }
      }
      res = r.res
    } else res = await send(w, timeoutMs)
  } catch (e) {
    await fail(w, e as Error)
    throw e
  }
  return finish(w, res)
}

/** 这一步要先占住哪些包。编译不改内容，不占：存盘时有没有别的对话改到一半由 guardSave 问 */
function claimTargets(op: string, kind: Kind, args: Res): string[] {
  const own = kind === 'asset' && !['asset.revert', 'asset.undo', 'bp.compile'].includes(op)
  if (!own && op !== 'asset.reimport' && !writesAtOnce(op, args)) return []
  return (isBatchArgs(args) ? itemPaths(args) : [args.path]).map(packageOf)
}

async function send({ ctx, card, op, args }: Write, timeoutMs: number): Promise<Res> {
  if (op === 'python') return runPython(card, ctx.project.root, String(args.code ?? ''), timeoutMs)
  // Lua GM（lua-gm/run.ts）：面板按扫描结果拼好的代码，桥接上就是 lua.exec；单独的操作名只为权限按「运行时」走
  if (op === 'lua.gm')
    return rpc(card, 'lua.exec', { code: args.code, timeoutMs: args.timeoutMs, world: args.world }, timeoutMs, WRITE)
  if (op === 'editor.spawn' && isOldBridge(card)) {
    const { res, dirtied } = await withDirtyDiff(card, () => rpc(card, op, args, timeoutMs, WRITE))
    const all = [...new Set([...(names(res.dirtied) ?? []), ...dirtied])]
    return { ...res, ...(all.length && { dirtied: all }) }
  }
  return rpc(card, op, args, timeoutMs, WRITE)
}

/** 回包里的名单；2.28 的有些字段是个数、不是名单（asset.revert 的 reverted），当没有 */
const names = (v: unknown) => (Array.isArray(v) ? v.map(String) : undefined)

/** UE 做了（或做了一部分）之后：占用、P4、备份。返回能撤回的备份 */
async function settle(w: Write, res: Res): Promise<string | undefined> {
  await settleOwners(w, res)
  if (w.save) return afterSave(w.ctx, w.save, res)
  return w.struct && afterStruct(w.ctx, w.op, w.struct, res)
}

const NOT_EDITS = ['bp.compile', 'asset.undo', 'asset.rename', 'asset.delete']

/** 存了、放弃了、删了的放开；改了的记到这个对话名下，占住了却没动到的也放开 */
async function settleOwners(w: Write, res: Res) {
  const { ctx, op, args } = w
  const p = ctx.project
  if (op === 'asset.save') {
    // removedPackages：世界分区里删掉的 Actor 自己的包
    const saved = names(res.savedPackages)
    return release(p, saved ? [...saved, ...(names(res.removedPackages) ?? [])] : (args.packages as string[]))
  }
  if (op === 'asset.revert') {
    // removed：没存过盘的新资源，直接丢掉了
    const reverted = names(res.reverted)
    return release(p, reverted ? [...reverted, ...(names(res.removed) ?? [])] : (args.packages as string[]))
  }
  const steps = res.batch ? (await readReport(res.report))?.steps : undefined
  // 结果文件读不到：不知道哪几个没做成，都当成动过
  const unknown = !!res.batch && !steps
  if (op === 'asset.delete') {
    const gone = steps?.flatMap((s) => (s.phase === 'apply' && s.state === 'ok' ? [packageOf(s.args?.path)] : []))
    // 回了失败但也写了一部分的走到这里：文件还在的没删掉，占用照旧
    release(p, gone ?? w.struct?.items.flatMap((i) => (i.file && existsSync(i.file) ? [] : [i.package])) ?? [])
  }
  // 运行时的操作只有动到了资源、关卡才报 dirtied（关卡里 Actor 的 CallInEditor 函数）
  const touched =
    w.kind === 'runtime'
      ? (names(res.dirtied) ?? []).map(packageOf)
      : steps
        ? touchedBySteps(op, steps)
        : touchedPackages(op, args, res)
  // 你在网页上做的只记真改了内容的：编译、撤回不是新的改动，改名、删除当场写盘了
  const clash = ctx.actor.kind === 'user' && NOT_EDITS.includes(op) ? [] : noteOwner(ctx, touched)
  if (!unknown)
    unclaim(
      ctx,
      w.fresh.filter((x) => !touched.includes(x)),
    )
  if (clash.length)
    res.warning = t('这些包另一个对话也改过、还没保存，这次的改动已经混在一起：{list}', { list: clash.join(', ') })
}

/** 失败的回包里说「这几个已经做成了」的字段：保存、放弃一批时有的成了有的没成 */
const DONE_PARTS = ['savedPackages', 'reverted', 'removed', 'removedPackages', 'written']

/** 没等到回复时怎么说：没有备份的（改名、关掉了备份）不能叫人去撤回 */
const unsure = (backup: string | undefined) =>
  [
    t('没等到回复，不知道有没有写进磁盘：等 UE 恢复后先读回来看，不要直接再做一遍。'),
    backup && t('写盘前的备份还在，要退回用 ue_undo（操作记录里的「撤回」）。'),
  ]
    .filter(Boolean)
    .join('\n')

/** 报了失败时 Agent 只看得到那一句话，回包里的名单、面板登记出的问题要写进去，不然它不知道改名已经写了一半 */
function doneNote({ ctx }: Write, body: Res) {
  const files = (names(body.written) ?? []).map((f) => path.relative(ctx.project.root, f))
  const more = files.length > 20 ? ` …（${files.length}）` : ''
  const p4 = (body.vcs as { error?: string } | undefined)?.error
  return [
    files.length && t('这几个已经存进磁盘了：{list}', { list: files.slice(0, 20).join('、') + more }),
    p4 && t('P4 里没登记全：{msg}', { msg: p4 }),
    body.backupNote,
  ]
    .filter(Boolean)
    .join('\n')
}

interface Leftover {
  /** 动过，或者不知道动没动 */
  touched: boolean
  backup?: string
  note?: string
}

/**
 * 没做成时磁盘上到底动没动。以前一失败就当成什么都没做：备份删掉、签出退掉，可是有的已经写了一部分，
 * 有的只是没等到回复、过一会儿照样执行，改坏了正好没有东西可还原
 */
async function leftover(w: Write, body: Res, told: boolean): Promise<Leftover> {
  const { ctx, op, save, struct } = w
  // 成了的照样登记、放开占用
  if (DONE_PARTS.some((k) => names(body[k])?.length)) {
    const backup = await settle(w, body)
    return { touched: true, backup, note: doneNote(w, body) }
  }
  if (struct) {
    // 变了的（2.29 删了文件、包没清干净就报失败）cancelStruct 已经按做成的登记了，这里只说清楚、放开没了的包
    const left = await cancelStruct(ctx, struct, told)
    if (told && op === 'asset.delete')
      release(
        ctx.project,
        struct.items.flatMap((i) => (i.file && !existsSync(i.file) ? [i.package] : [])),
      )
    const note =
      left && (left.unsure ? unsure(struct.backup) : t('虽然报了失败，磁盘上的文件已经动过了，先核对再继续。'))
    return { touched: !!left, backup: struct.backup, note: note || undefined }
  }
  if (!save) return { touched: false }
  const left = save.backup ? await settleFailedBackup(save.backup, told) : null
  if (!told) {
    const backup = left ? save.backup : undefined
    return { touched: true, backup, note: unsure(backup) }
  }
  if (!left || !save.backup) return { touched: false }
  // 2.28 一批里有一个存不进去就只回一句错，不说哪些已经存了：按磁盘上变了的补上，走同一套登记
  const done = (await readBackup(save.backup))?.files ?? []
  const savedPackages = done.map((f) => f.package)
  const backup = await settle(w, { ...body, saved: left.touched, savedPackages })
  return { touched: true, backup, note: t('这几个已经存进磁盘了：{list}', { list: savedPackages.join('、') }) }
}

/** 没做成：清理、记一条失败的记录。写盘的动过（或说不准）时备份留着，那条记录照样能撤回 */
async function fail(w: Write, e: Error) {
  // 收尾出的错在 finish 里已经处理过，走到这里说明进程随后也没了，不能再把备份当成没用上的删掉
  if (w.finishing) return
  // 用户自己已经在编辑器里撤掉了：什么都没做、也没什么没做成，记一条失败只会让人以为没撤回来
  if (w.op === 'asset.undo' && isAlreadyUndone(e.message)) return
  const { noReply, body = {} } = e as BridgeError
  const p = w.ctx.project
  // 清理本身出错不能盖掉 UE 说的原因；备份原样留着
  const left = await leftover(w, body, !noReply).catch((x: Error): Leftover => ({
    touched: true,
    backup: w.save?.backup ?? w.struct?.backup,
    note: x.message,
  }))
  // 分成几段的只撤掉了一部分：撤掉的那部分之前存过盘时，不再存一次就等于没撤
  const unsaved = w.op === 'asset.undo' ? unsavedPackages(w.args, body) : []
  const dirtied = [...new Set([...(names(body.dirtied) ?? []).map(packageOf), ...unsaved])]
  if (dirtied.length) noteOwner(w.ctx, dirtied)
  // UE 明确说没做成、也没留下改动：新占的放开（失败时连带弄脏了别的包，也不等于改到了它们）。没等到回复的不知道改没改，继续占着
  if (!noReply && !left.touched)
    unclaim(
      w.ctx,
      w.fresh.filter((x) => !dirtied.includes(x)),
    )
  if (left.note) e.message += `\n${left.note}`
  if (unsaved.length) e.message += `\n${unsavedNote(unsaved)}`
  await record(p.id, {
    ...base(w),
    ok: false,
    error: e.message,
    ...(left.backup && undoOf(w.op, w.args, {}, '', left.backup)),
  })
}

const base = ({ ctx, card, op, args, kind, world }: Write): Omit<HistoryItem, 'id' | 'at' | 'ok'> => ({
  actor: ctx.actor,
  pid: card.pid,
  instanceKind: card.kind,
  // 资源不属于哪个世界：不带世界，PIE 停了也还能撤回
  world: kind === 'runtime' ? world : '',
  op,
  summary: describe(op, args),
  ...(ctx.undoOf && { undoOf: ctx.undoOf }),
})

/**
 * UE 做完了：登记、记操作记录。这里出的错（P4 起不来、磁盘写不了）是面板这边的，
 * 以前会掉进失败那条路：成功的保存被报成失败，写盘前的备份还被删掉
 */
async function finish(w: Write, res: Res): Promise<Res> {
  w.finishing = true
  const { ctx, card, op, args } = w
  const p = ctx.project
  const trouble: string[] = []
  const kept = w.save?.backup ?? w.struct?.backup
  const backup = await settle(w, res).catch(async (e: Error) => {
    trouble.push(e.message)
    // 登记到一半：备份按磁盘上真变了的封口；连这也做不了就整份留着
    const left = kept && (await settleFailedBackup(kept, true).catch(() => ({ touched: [], unsure: true })))
    return left ? kept : undefined
  })
  // 后台编辑器没有推送通道：AssetForge 作业的进度由服务端转成推送（uekit/follow.ts）
  if (card.kind !== 'editor' && (op === 'forge.import' || op === 'forge.export') && typeof res.job === 'string')
    followJob(p, card, res.job)
  const note = oldEditNote(card, op, args)
  if (note) res.note = [res.note, note].filter(Boolean).join('\n')
  const world = String(res.world ?? w.world)
  const undo = res.batch && !backup ? await batchUndo(op, res, args, world) : undoOf(op, args, res, world, backup)
  const item = await record(p.id, {
    ...base(w),
    prev: res.prev,
    value: res.value ?? args.value,
    ok: true,
    ...(op === 'gt.run' && typeof res.runId === 'string' && { runId: res.runId }),
    ...undo,
  }).catch((e: Error) => {
    trouble.push(e.message)
    return undefined
  })
  if (trouble.length)
    throw new BridgeError(
      t('UE 已经做完了（{what}），不要再做一遍；是面板这边的登记没做完：{why}', {
        what: describe(op, args),
        why: trouble.join('；'),
      }) + (item && backup ? `\n${t('写盘前的备份还在，要退回用 ue_undo（操作记录里的「撤回」）。')}` : ''),
    )
  return { ...res, instance: { pid: card.pid, kind: card.kind }, history: item?.id }
}
