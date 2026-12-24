import { compileBeforeSave, gateOfJob, type CompileGate, type GateOptions } from '../bp-check/compile-before-save.ts'
import { ask } from '../ask.ts'
import { withGrant } from '../confirm-grants.ts'
import { BridgeError } from '../instances.ts'
import { resumeJob } from '../long-ops.ts'
import { runOp, type OpCtx } from '../ops.ts'
import { t } from '../util.ts'
import { hasUserEdits } from './others.ts'
import { ownedBy } from './owners.ts'
import { packageOf } from './targets.ts'

/**
 * 资源写盘的唯一入口：ue_save、网页「签出并保存」、换地图前保存都走这里——先编译、全过才存。
 * 以前网页和换地图直接发 asset.save，编不过的蓝图照样存下来进了变更列表（体检 P10）
 */
export interface SaveOptions extends GateOptions {
  /** 跳过编译检查：只在用户明确要求时 */
  compile?: boolean
}

export type SaveOutcome =
  | { state: 'saved'; res: Record<string, unknown> }
  /** 没编过，整批没存 */
  | { state: 'blocked'; message: string }
  /** 还在编译：带作业号再来一次接着等，编过了接着存。stuck 是现在问不到进度的原因（UE 停在断点上……） */
  | { state: 'compiling'; job: string; packages: string[]; stuck?: string }

export interface DirtyItem {
  package: string
  file: string
  readOnly?: boolean
  isNew?: boolean
  /** UELink 2.29：面板 / Agent 改过；里面有别人（用户手动）的改动；主资源的类 */
  byPanel?: boolean
  othersEdited?: boolean
  class?: string
}

export async function dirtyItems(ctx: OpCtx, all = false): Promise<DirtyItem[]> {
  const r = (await runOp(ctx, 'asset.dirty', all ? { all: true } : {})) as { items?: DirtyItem[] }
  return r.items ?? []
}

const names = (list: string[]) =>
  list.slice(0, 20).join('\n') + (list.length > 20 ? `\n…还有 ${list.length - 20} 个` : '')

export interface Scope {
  packages: string[]
  /** 不是这个对话改的，没动 */
  others: string[]
  /** 这个对话改过、里面还有用户手动改的，也没动 */
  mixed: string[]
}

/**
 * 要保存 / 放弃哪些包。写了 packages 就是它们；没写时只算这个对话自己改的——
 * 以前空着发给 UE，UE 当成「一个都没有」却回成功，Agent 以为存好了（体检 P09 / A11）；
 * 也不能直接当成「全部」：里面可能有用户手动改了一半、或别的对话正在改的。
 * 同一个包里两边都改过的也不自动动：以前会把用户改了一半的一起写盘、进变更列表，一句提示都没有
 */
export async function scopeOf(ctx: OpCtx, given: unknown, verb: '保存' | '放弃', force = false): Promise<Scope> {
  const list = (Array.isArray(given) ? given : typeof given === 'string' && given ? [given] : []).map(packageOf)
  if (list.length) {
    const bad = list.filter((x) => !x.startsWith('/'))
    if (bad.length) throw new BridgeError(`packages 要写包名（/Game/...），这几个不对：${bad.join('、')}`)
    return { packages: [...new Set(list)], others: [], mixed: [] }
  }
  const items = await dirtyItems(ctx)
  const dirty = items.map((i) => i.package)
  if (!dirty.length) throw new BridgeError(`没有${verb}：现在没有改过还没保存的资源`)
  if (ctx.actor.kind !== 'agent') return { packages: dirty, others: [], mixed: [] }
  const mine = dirty.filter((x) => ownedBy(ctx, x))
  if (!mine.length)
    throw new BridgeError(
      `没有${verb}：没写 packages 时只${verb}这个对话改过的，这些没保存的都不是（可能是用户手动改的，或别的对话在改）：\n${names(dirty)}\n确实要${verb}哪几个，就在 packages 里写明`,
    )
  const others = dirty.filter((x) => !mine.includes(x))
  // 带 force 的放弃会列出来请用户确认，不用再分
  const mixed = force
    ? []
    : items.filter((i) => mine.includes(i.package) && hasUserEdits(ctx.project, i)).map((i) => i.package)
  const packages = mine.filter((x) => !mixed.includes(x))
  if (!packages.length)
    throw new BridgeError(
      `没有${verb}：这个对话改过的这几个里面还有用户手动改的：\n${names(mixed)}\n${MIXED_HOW[verb]}`,
    )
  return { packages, others, mixed }
}

const MIXED_HOW = {
  保存: '要连用户改的一起存，就在 packages 里写明（会请用户确认）',
  放弃: '要连用户改的一起放弃，就带 force=true（会请用户确认，放弃了找不回来）',
}

/** 没写 packages 时没动的那些，写进结果：不说的话 Agent 以为全存好了 */
export const leftOut = ({ others, mixed }: Pick<Scope, 'others' | 'mixed'>, verb: '保存' | '放弃') => ({
  ...(others.length && {
    others: others.slice(0, 20),
    othersNote: `这 ${others.length} 个没保存的不是这个对话改的，没有动`,
  }),
  ...(mixed.length && {
    mixed: mixed.slice(0, 20),
    mixedNote: `这 ${mixed.length} 个你也改过，但里面还有用户手动改的，没有${verb}：${MIXED_HOW[verb]}`,
  }),
})

/** 编译还没完的保存：记住要存哪些，带作业号再来时接着做（以前要从头再编一遍，编得久的永远存不下来，体检 P14） */
const waiting = new Map<string, { packages: string[]; opts: SaveOptions }>()
const keyOf = (ctx: OpCtx, job: string) => `${ctx.project.id}|${job}`

export async function savePackages(ctx: OpCtx, packages: string[], opts: SaveOptions = {}): Promise<SaveOutcome> {
  if (opts.compile === false) return write(ctx, packages)
  opts = { ...opts, forUser: ctx.actor.kind === 'user' }
  return afterGate(ctx, packages, opts, await compileBeforeSave(ctx, packages, opts))
}

/** 带 job 再来：接着等编译，编过了接着存 */
export async function resumeSave(ctx: OpCtx, job: string): Promise<SaveOutcome> {
  const key = keyOf(ctx, job)
  const w = waiting.get(key)
  if (!w) throw new BridgeError(`没有在等的保存 ${job}（已经存过，或面板重启过）：重新调一次 ue_save，不带 job`)
  const gate = await gateOfJob(w.packages, await resumeJob(ctx.project.id, job), w.opts)
  if (!gate.job) waiting.delete(key)
  return afterGate(ctx, w.packages, w.opts, gate)
}

/** 一直等到存好或确定不能存：网页和换地图用（没有作业号可以带回来接着等）；等满 ms 还没编完就报错，编译在 UE 里接着做完但不保存 */
export async function saveAndWait(
  ctx: OpCtx,
  packages: string[],
  opts: SaveOptions = {},
  ms = 600000,
): Promise<SaveOutcome> {
  const end = Date.now() + ms
  let r = await savePackages(ctx, packages, opts)
  while (r.state === 'compiling') {
    if (Date.now() > end)
      throw new BridgeError(
        [t('编译了 {s} 秒还没完，没有保存：等它编完再存一次', { s: Math.round(ms / 1000) }), r.stuck]
          .filter(Boolean)
          .join('\n'),
      )
    r = await resumeSave(ctx, r.job)
  }
  return r
}

async function afterGate(ctx: OpCtx, packages: string[], opts: SaveOptions, gate: CompileGate): Promise<SaveOutcome> {
  if (gate.job) {
    waiting.set(keyOf(ctx, gate.job), { packages, opts })
    if (waiting.size > 50) waiting.delete(waiting.keys().next().value as string)
    return { state: 'compiling', job: gate.job, packages, ...(gate.stuck && { stuck: gate.stuck }) }
  }
  if (!gate.ok) return { state: 'blocked', message: gate.message ?? t('编译没通过，没有保存') }
  return write(ctx, packages)
}

async function write(ctx: OpCtx, packages: string[]): Promise<SaveOutcome> {
  const res = await runOp(ctx, 'asset.save', { packages }, 300000)
  // 一个文件都没写却回成功：多半是包名对不上，不能当成存好了。放进关卡又删掉、从没存过盘的 Actor 本来就没有文件可写，
  // UE 只在 removedPackages 里说包没了（2.29），这也是存好了；以前当成失败，Agent 会反复重试
  const did = ['saved', 'removed', 'removedPackages'].some((k) => Array.isArray(res[k]) && res[k].length > 0)
  if (!did)
    throw new BridgeError(
      t('UE 说保存成功，但一个文件都没有写：{list}。用 ue_asset action=dirty 看现在有哪些没保存的', {
        list: packages.join('、'),
      }),
    )
  return { state: 'saved', res }
}

/** 放弃没保存的改动：不写 packages 只放弃这个对话改的；带 force 才动别人的（ops.ts 的 guardRevert 会先请用户确认） */
export async function revertPackages(ctx: OpCtx, a: Record<string, unknown>) {
  const { packages, ...left } = await scopeOf(ctx, a.packages, '放弃', !!a.force)
  const res = await runOp(ctx, 'asset.revert', { packages, ...(a.force ? { force: true } : {}) }, 300000)
  return { ...res, ...leftOut(left, '放弃') }
}

/** Agent 要停后台编辑器、连里面没保存的一起丢掉：先请用户确认 */
export async function askDiscardBackground(ctx: OpCtx) {
  await ask(
    ctx,
    withGrant('discard', {
      title: t('Agent 要关掉后台编辑器，丢掉里面没保存的改动'),
      detail: t('放弃后不能恢复。'),
    }),
  )
}
