import { offlineClasses, offlineRows } from './catalog/classes.ts'
import { classIndex } from './catalog/class-index.ts'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { assetChildren } from './asset-folders.ts'
import { assetQuery } from './asset-query.ts'
import { newlyDirty, pythonTxId, pythonWrapper } from './python-run.ts'
import { autoBackground, ensureBackground, noBackgroundMsg } from './editor.ts'
import { editorStartingWhy } from './launch/bg-guard.ts'
import { record } from './history.ts'
import { ask } from './ask.ts'
import { BridgeError, liveCards, olderVersion, pickCard, rpc, type Card } from './instances.ts'
import type { PluginConfirm } from '../../sdk/server.ts'
import { dangerGrant, withGrant, type UeGrant } from './confirm-grants.ts'
import { isBatchArgs, keepJob, runAsJob } from './long-ops.ts'
import { batchUndo } from './batch/undo.ts'
import { describe } from './op-describe.ts'
import { dryRunNeeds, isLevelPath, kindOf, wantsAssets, type Kind } from './op-kind.ts'
import { undoOf } from './op-undo.ts'
import { sealBackup } from './safety/backup.ts'
import { dangerIn } from './safety/danger.ts'
import { claim, noteOwner, ownerOf, release } from './safety/owners.ts'
import { afterSave, afterStruct, beforeSave, beforeStruct, cancelStruct, writesAtOnce } from './safety/p4-flow.ts'
import { itemPaths, packageOf, targetKind } from './safety/targets.ts'
import { touchedPackages } from './safety/touched.ts'
import { followJob } from './uekit/follow.ts'
import { FORGE_DISK_OPS, forgeFromDisk } from './uekit/forge-disk.ts'
import { GT_DISK_OPS, gtFromDisk } from './uekit/gt-disk.ts'
import { GT_REF_OPS, gtRefOp } from './uekit/gt-ref/ops.ts'
import { ensureLuaConfig } from './lua/settings.ts'
import type { Actor, HistoryItem, Target, UeProject } from './types.ts'
import { c, t } from './util.ts'
import { expandInline, refreshBeforeRun } from './uekit/gt-expand/index.ts'
import { offlineFirst } from './uasset/route.ts'
import { primeNativeDefaults } from './uasset/defaults/prime.ts'

/**
 * 所有对 UE 的操作都走这里（网页和 Agent 工具共用）：选目标进程、按权限放行或请你确认、危险命令确认、
 * 资源操作在编辑器没开时转给后台编辑器、写操作记进操作记录（设计文档 3.1、3.4、6）。
 */
export interface OpCtx {
  project: UeProject
  actor: Actor
  /** Agent 调用时：对话里的「允许 / 拒绝」卡片（面板插件接口 2） */
  confirm?: (req: PluginConfirm) => Promise<{ allow: boolean; message: string }>
  target?: Target
  /** 网页上你已经在弹窗里确认过危险命令 */
  confirmed?: boolean
  /** 你批准过的 Lua 片段的代码（lua-debug/snippets.ts）：Agent 执行它时不再逐次确认 */
  approvedLua?: string
  /**
   * 工具自己发的控制台命令，不是 Agent 写的（ue_editor open_map 在旧 UELink 上用 `open` 换图，editor-tools/map.ts）：
   * 不按「危险命令」弹卡，权限照「运行时」走。只在服务端代码里设，Agent 和网页传不进来
   */
  internalConsole?: boolean
  /** 对话里这次工具调用那一行的进度（面板插件接口的 ctx.progress）：等得久的工具（ue_gametest job）报跑到哪了 */
  progress?: (text: string) => void
}

/**
 * 设成只读的那一档：用户的指令优先（面板 ADR 0070，用户 2026-11-19 定），不再直接报错，
 * 弹确认卡问放不放行；放行不改设置，选「本对话不再询问」时这个对话里同一类不再问（confirm-grants.ts）。
 * 不在对话里（没法弹卡）时 ask 照旧报错
 */
async function readOnlyAsk(ctx: OpCtx, grant: UeGrant, title: string, what: string) {
  // 不在对话里（定时任务、网页外的调用）没法问：按设置拦下，原因写清是哪一档
  if (!ctx.confirm) throw new BridgeError(t('{title}（这次调用没法弹确认卡片，按设置拦下）：{what}', { title, what }))
  await ask(ctx, withGrant(grant, { title, detail: `${what}\n${t('放行不改「权限与设置」。')}` }))
}

/** Agent 的权限（设计文档 6）：你在网页上的操作不受这个限制 */
async function checkPerms(ctx: OpCtx, op: string, kind: Kind, args: Record<string, unknown>) {
  if (ctx.actor.kind !== 'agent') return
  const { runtime, asset, struct, python } = ctx.project.perms
  const what = describe(op, args)
  if (kind === 'runtime') {
    if (runtime === 'read')
      return readOnlyAsk(ctx, 'readonly:runtime', t('「权限与设置」里 Agent 对运行时是只读，这次放行吗'), what)
    // 任意 Lua 代码能做的事没有边界：不管权限设成什么，Agent 执行都先请你确认（用户 2026-11-10 定）；
    // 卡上可选「本对话不再询问」，之后这个对话里执行 Lua 不再问（用户 2026-11-25）
    // 例外：你在 Lua 页批准过的片段（代码没改过）按「运行时」权限走，不再逐次确认（设计稿四.4）
    const approved = op === 'lua.exec' && !!ctx.approvedLua && ctx.approvedLua === args.code
    if (op === 'lua.exec' && !approved)
      await ask(ctx, withGrant('lua-exec', { title: t('Agent 要在 UE 里执行 Lua 代码'), detail: what }))
    else if (runtime === 'ask')
      await ask(ctx, withGrant('runtime-write', { title: t('Agent 要改正在运行的 UE'), detail: what }))
  } else if (kind === 'asset') {
    if (asset === 'read')
      return readOnlyAsk(ctx, 'readonly:asset', t('「权限与设置」里 Agent 对资源是只读，这次放行吗'), what)
  } else if (kind === 'struct') {
    if (struct === 'read')
      return readOnlyAsk(ctx, 'readonly:struct', t('「权限与设置」里没有允许 Agent 新建、复制、改名，这次放行吗'), what)
    if (struct === 'ask')
      await ask(
        ctx,
        op.startsWith('editor.')
          ? withGrant('editor-level', { title: t('Agent 要改编辑器里打开的关卡'), detail: what })
          : withGrant('struct', { title: t('Agent 要新建 / 复制 / 改名 UE 资源'), detail: what }),
      )
  } else if (kind === 'delete') {
    if (struct === 'read')
      return readOnlyAsk(ctx, 'readonly:delete', t('「权限与设置」里没有允许 Agent 删除资源，这次放行吗'), what)
    // 删除跟结构性操作同一档：设成「允许，不用问我」就不再确认（用户 2026-11-19 定）
    if (struct === 'ask') await ask(ctx, withGrant('delete', { title: t('Agent 要删除 UE 资源'), detail: what }))
  } else if (kind === 'python') {
    if (python === 'read')
      return readOnlyAsk(ctx, 'readonly:python', t('「权限与设置」里没有打开「执行 Python」，这次放行吗'), what)
    if (python === 'ask')
      await ask(ctx, withGrant('python', { title: t('Agent 要在 UE 编辑器里执行 Python'), detail: what }))
  } else if (kind === 'save') {
    if (asset === 'read')
      return readOnlyAsk(ctx, 'readonly:save', t('「权限与设置」里 Agent 对资源是只读，要保存，这次放行吗'), what)
    if (asset === 'ask')
      await ask(ctx, withGrant('save', { title: t('Agent 要保存 UE 资源（P4 项目会先签出）'), detail: what }))
  }
}

async function chooseCard(ctx: OpCtx, op: string, args: Record<string, unknown>): Promise<Card> {
  const cards = await liveCards(ctx.project.root)
  const target = ctx.target ?? { instance: ctx.project.target.kind || undefined }
  const assets = wantsAssets(op, args)
  // 运行时操作只发给有游戏世界的进程；资源操作谁都行，编辑器没开时起后台编辑器
  const live = cards.filter((x) => x.kind !== 'background')
  if (assets && !live.length && !(ctx.target?.instance && ctx.target.instance !== 'background')) {
    const bg = cards.find((x) => x.kind === 'background')
    if (bg) return bg
    // 编辑器开着但没写名片（UELink 没加载、开的是另一份工程、还在加载）：先说这个，别让人去起后台编辑器
    // （用户 2026-11-24：编辑器明明开着，却提示要启动后台编辑器）
    const busy = await editorStartingWhy(ctx.project).catch(() => undefined)
    if (busy) throw new BridgeError(busy)
    if (!autoBackground()) throw new BridgeError(noBackgroundMsg())
    return ensureBackground(ctx.project)
  }
  const card = pickCard(cards, target.instance ? target : undefined, 'editor', !assets)
  if (!card)
    throw new BridgeError(
      assets
        ? t('没有可用的 UE 进程')
        : t('UE 没在运行（或没装桥接插件）：先启动编辑器 / 游戏，运行时操作才有对象可操作'),
    )
  return card
}

/** Lua、GameTest 操作前把「权限与设置 → Lua」下发给这个进程（lua/settings.ts） */
const luaReady = (ctx: OpCtx, card: Card, op: string) =>
  ensureLuaConfig(ctx.project, card, op, (o, a) => rpc(card, o, a, 10000))

/**
 * 发给 UE 之前的关：批量里资源和运行时对象混着、旧 UELink 不认演练、没写要保存哪些……不清楚要动什么的一律不执行
 */
function guardArgs(op: string, args: Record<string, unknown>) {
  if (op === 'set' && targetKind(args) === 'mixed')
    throw new BridgeError('没有执行：paths / items 里资源和运行时对象混在一起，权限和撤回的办法不一样，分成两次调')
  if ((op === 'asset.save' || op === 'asset.revert') && !(args.packages as unknown[] | undefined)?.length)
    throw new BridgeError(t('没有执行：要写明 packages（哪些资源），空着时 UE 什么都不会做'))
}

/** 会让编辑器退出、换掉关卡的命令：GM、ue_call 里带的也认。网页上你自己敲控制台时由页面弹确认 */
async function guardDanger(ctx: OpCtx, op: string, args: Record<string, unknown>) {
  const hit = ctx.internalConsole ? undefined : dangerIn(op, args, String(c().config().dangerous ?? ''))
  if (!hit) return
  if (ctx.actor.kind === 'user') {
    if (op !== 'console' || ctx.confirmed) return
    throw new BridgeError(t('「{cmd}」是危险命令（{rule}），要先确认', { cmd: hit.what, rule: hit.rule }))
  }
  await ask(
    ctx,
    dangerGrant(hit.rule, {
      title: t('Agent 要执行危险命令'),
      detail: `${hit.what}\n${t('匹配规则：{rule}', { rule: hit.rule })}`,
    }),
  )
}

/** 放弃改动收不回来：不是这个对话改的（别的对话的、你手动改的），和 UE 说里面混着你手动改的（force），先问你 */
async function guardRevert(ctx: OpCtx, args: Record<string, unknown>) {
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
  // 没有主的：多半是你在编辑器里手动改的（面板重启过也认不出是谁改的），点名放弃也要先问
  if (args.force || packages.some((x) => ownerOf(ctx.project, x) !== taskId)) {
    await ask(
      ctx,
      withGrant('discard', {
        title: t('Agent 要放弃没保存的改动，里面可能有你手动改的'),
        detail: `${packages.join('\n')}\n${t('放弃后不能恢复。')}`,
      }),
    )
    // 问过了：UE 那边不用再按「里面有手动改的」拦一次
    args.force = true
  }
}

/** 这一步要先占住哪些包 */
function claimTargets(op: string, kind: Kind, args: Record<string, unknown>): string[] {
  const own = kind === 'asset' && op !== 'asset.revert' && op !== 'asset.undo'
  if (!own && op !== 'asset.reimport' && !writesAtOnce(op, args)) return []
  return (isBatchArgs(args) ? itemPaths(args) : [args.path]).map(packageOf)
}

export async function runOp(
  ctx: OpCtx,
  op: string,
  rawArgs: Record<string, unknown> = {},
  timeoutMs = 30000,
  /** 长操作交给 UE 当作业跑（long-ops.ts）：没等到结果时回作业号，只给 Agent 工具用（网页按同步结果写的） */
  opts: { job?: boolean } = {},
): Promise<Record<string, unknown>> {
  const args = { ...rawArgs }
  let kind = kindOf(op, args)
  guardArgs(op, args)
  // 非蓝图函数（受保护、私有、没标 BlueprintCallable）只让网页上你自己点的执行；Agent 的 ue_call 只能调蓝图开放的（用户 2026-11-11 定）
  // 用户的指令优先（面板 ADR 0070）：不再直接拒绝，弹卡问这一次放不放行
  if (op === 'call' && args.any && ctx.actor.kind !== 'user')
    await ask(
      ctx,
      withGrant('call-any', {
        title: t('Agent 要调用没有对蓝图开放的函数'),
        detail: `${describe(op, args)}\n${t('Agent 默认只能调用蓝图开放的函数（BlueprintCallable、Exec 或标了 AgentPanel 的）。')}`,
      }),
    )
  await guardDanger(ctx, op, args)
  if (op === 'asset.revert') await guardRevert(ctx, args)
  // 关卡里的对象：是在改编辑器打开的关卡，还是在改运行中的游戏，选定进程才知道，权限到那时再查
  const maybeLevel = op === 'set' && !args.dryRun && !isBatchArgs(args) && isLevelPath(String(args.path ?? ''))
  if (!maybeLevel) await checkPerms(ctx, op, kind, args)
  const early = await runElsewhere(ctx, op, args, timeoutMs)
  if (early) return early
  // 编辑器没开：能从文件读的读操作直接读磁盘上的资源（server/uasset/），不为看结构起后台编辑器
  const off = await offlineFirst(ctx.project, ctx.target, op, args, kind === 'read' && wantsAssets(op, args))
  if (off.res) return off.res
  const card = await chooseCard(ctx, op, args).catch((e: Error) => {
    throw off.why ? new BridgeError(`${t('从文件读不了：{why}', { why: off.why })}\n${e.message}`) : e
  })
  const needs = dryRunNeeds(op, args)
  if (needs && olderVersion(card.bridge || '0.0.0', needs))
    throw new BridgeError(
      `没有执行：这个 UE 进程的 UELink 是 ${card.bridge || '很旧的版本'}，还不认这个操作的演练，发过去会直接真改。在 UE 页「UE 插件」升级到 ${needs} 并重新编译，或去掉 dryRun 真改（能 ue_undo 撤回）`,
    )
  if (maybeLevel) {
    if (card.kind === 'editor') kind = 'asset'
    await checkPerms(ctx, op, kind, args)
  }
  // 编辑器开着：后台顺手记下离线读时缺的 C++ 默认值（uasset/defaults/prime.ts，有限流），以后编辑器没开也能看全属性
  void primeNativeDefaults(ctx.project, card)
  await luaReady(ctx, card, op)
  const world = String(args.world ?? ctx.target?.world ?? (ctx.target ? '' : ctx.project.target.world) ?? '')
  if (world && !args.world) args.world = world
  const batch = isBatchArgs(args)
  // 批量一律走作业
  if (batch) opts = { ...opts, job: true }
  if (op === 'assets') return searchAssets(ctx, card, args, timeoutMs)
  // 蓝图演练：真实执行后桥接自己取消，不留改动，也不进操作记录
  if (kind === 'read' || (op === 'bp.edit' && args.dryRun)) return readOp(ctx, card, op, args, timeoutMs, !!opts.job)
  // 每个资源都要占住：别的对话正改着没保存的不让动
  for (const pkg of claimTargets(op, kind, args)) await claim(ctx, card, pkg)
  return writeOp(ctx, card, op, args, timeoutMs, { kind, world, job: !!opts.job })
}

/** 不用（或不只用）UE 进程就能答的：文件夹树、类表、GameTest 和 AssetForge 的磁盘数据；不归这里管的回 undefined */
async function runElsewhere(
  ctx: OpCtx,
  op: string,
  args: Record<string, unknown>,
  timeoutMs: number,
): Promise<Record<string, unknown> | undefined> {
  // 执行 GM、对象调用、脚本函数：跑场景前按 GM 库、函数库重新展开（库在上次存盘后改过也跟上）
  if (op === 'gt.run') await refreshBeforeRun(ctx.project, args)
  await expandInline(ctx.project, op, args)
  // 文件夹树：自己挑进程，没有编辑器或桥接旧时扫磁盘；不进 ASSET_OPS，免得为列目录启动后台编辑器（asset-folders.ts）
  if (op === 'assets.children') return { ...(await assetChildren(ctx, args, timeoutMs)) }
  // GameTest 对象引用：几个操作先核对 GameTest 版本，gt.props 补 Lua 声明字段（uekit/gt-ref/）。gt.migrate 随 v5 删掉（旧脚本不迁移）
  if (op === 'gt.migrate') throw new BridgeError(t('旧格式不再支持，请按新写法重写'))
  // 「类」下拉的本地索引：整张类表记在面板、网页本地建树和搜（catalog/class-index.ts）
  if (op === 'gt.classes' && args.all === true)
    return {
      ...(await classIndex(ctx.project, args, {
        live: async (lua, fresh) => {
          const card = await chooseCard(ctx, op, args)
          await luaReady(ctx, card, op)
          return (await rpc(
            card,
            op,
            { all: true, ...(lua ? { lua: true } : {}), ...(fresh ? { fresh: true } : {}) },
            timeoutMs,
          )) as Record<string, unknown>
        },
        disk: (lua, fresh) => offlineRows(ctx.project, lua, fresh),
      })),
    }
  if (GT_REF_OPS.has(op))
    return gtRefOp(op, args, {
      project: ctx.project,
      pick: () => chooseCard(ctx, op, args),
      send: async (card, a) => ({
        ...(await luaReady(ctx, card, op).then(() => rpc(card, op, a, timeoutMs))),
        instance: { pid: card.pid, kind: card.kind },
      }),
      offlineClasses: async (a, note) => ({ ...(await offlineClasses(ctx.project, a, note)) }),
      // 只读实例表这一层、不列函数；旧 UELink、没装 UnLua 时出错就不补（gtRefOp 吞掉）
      luaFields: async (card, path) =>
        (await rpc(card, 'lua.get', { path, keys: [], functions: false, limit: 1000 }, timeoutMs)) as Record<
          string,
          unknown
        >,
    })
  // GameTest 的只读操作：编辑器没开（或网页说它正忙、要磁盘上的）时直接读场景、报告和历史文件（uekit/gt-disk.ts）
  if (
    GT_DISK_OPS.has(op) &&
    (args.disk === true || !(await liveCards(ctx.project.root)).some((x) => x.kind === 'editor'))
  )
    return gtFromDisk(ctx.project.root, op, args)
  // AssetForge 页先从磁盘列配置根下的 JSON（uekit/forge-disk.ts），同步状态再由 UE 补：不为了列文件等编辑器、拉后台编辑器
  if (FORGE_DISK_OPS.has(op) && args.disk === true) return forgeFromDisk(ctx.project.root, op, args)
  delete args.disk
  return undefined
}

/** 只读和演练：不进操作记录 */
async function readOp(
  ctx: OpCtx,
  card: Card,
  op: string,
  args: Record<string, unknown>,
  timeoutMs: number,
  job: boolean,
) {
  const instance = { pid: card.pid, kind: card.kind }
  if (!job) return { ...(await rpc(card, op, args, timeoutMs)), instance }
  const r = await runAsJob(card, op, args, timeoutMs)
  if (!r.done)
    keepJob(ctx.project.id, String(r.res.job), {
      card,
      finish: async (x) => ({ ...x, instance }),
      fail: async () => {},
    })
  return { ...r.res, instance }
}

/** 会改东西的：写盘的先签出、备份，做完登记进 P4、记占用和操作记录（作业晚到的结果也走同一套收尾） */
async function writeOp(
  ctx: OpCtx,
  card: Card,
  op: string,
  args: Record<string, unknown>,
  timeoutMs: number,
  o: { kind: Kind; world: string; job: boolean },
) {
  const p = ctx.project
  if (op === 'asset.save' || op === 'asset.revert') args.packages = (args.packages as string[]).map(packageOf)
  const save = op === 'asset.save' ? await beforeSave(ctx, card, args.packages as string[]) : undefined
  const struct = writesAtOnce(op, args) ? await beforeStruct(ctx, card, op, args) : undefined
  const instance = { pid: card.pid, kind: card.kind }
  const base: Omit<HistoryItem, 'id' | 'at' | 'ok' | 'summary'> = {
    actor: ctx.actor,
    pid: card.pid,
    instanceKind: card.kind,
    // 资源不属于哪个世界：不带世界，PIE 停了也还能撤回
    world: o.kind === 'runtime' ? o.world : '',
    op,
  }
  /** UE 做了（或做了一部分）之后：P4、备份、占用。返回能撤回的备份 */
  const settle = async (res: Record<string, unknown>) => {
    const backup = save ? await afterSave(ctx, save, res) : struct ? await afterStruct(ctx, op, struct, res) : undefined
    if (op === 'asset.save') release(p, (res.savedPackages as string[]) ?? (args.packages as string[]))
    else if (op === 'asset.revert') release(p, (res.reverted as string[]) ?? (args.packages as string[]))
    else if (op === 'asset.delete') release(p, struct?.items.map((i) => i.package) ?? [])
    else if (o.kind !== 'runtime') {
      const clash = noteOwner(ctx, touchedPackages(op, args, res))
      if (clash.length)
        res.warning = t('这些包另一个对话也改过、还没保存，这次的改动已经混在一起：{list}', { list: clash.join(', ') })
    }
    return backup
  }
  const fail = async (e: Error) => {
    const body = (e as BridgeError).body
    // 保存、放弃一批时有的成了有的没成：成了的照样登记、放开占用，不能因为一个失败全当没做
    const partly = !!body && ['savedPackages', 'reverted'].some((k) => (body[k] as unknown[] | undefined)?.length)
    const backup = partly ? await settle(body) : undefined
    if (!partly && struct) await cancelStruct(ctx, struct)
    if (!partly && save?.backup) await sealBackup(save.backup, () => false)
    await record(p.id, {
      ...base,
      summary: describe(op, args),
      ok: false,
      error: e.message,
      ...(backup && undoOf(op, args, {}, '', backup)),
    })
  }
  const finish = async (res: Record<string, unknown>) => {
    const backup = await settle(res)
    // 后台编辑器没有推送通道：AssetForge 作业的进度由服务端转成推送（uekit/follow.ts）
    if (card.kind !== 'editor' && (op === 'forge.import' || op === 'forge.export') && typeof res.job === 'string')
      followJob(p, card, res.job)
    const item = await record(p.id, {
      ...base,
      summary: describe(op, args),
      prev: res.prev,
      value: res.value ?? args.value,
      ok: true,
      ...(op === 'gt.run' && typeof res.runId === 'string' && { runId: res.runId }),
      ...(res.batch && !backup
        ? await batchUndo(op, res, args, String(res.world ?? o.world))
        : undoOf(op, args, res, String(res.world ?? o.world), backup)),
    })
    return { ...res, instance, history: item.id }
  }
  const send = async (): Promise<Record<string, unknown>> => {
    if (op === 'python') return python(card, p.root, String(args.code ?? ''), timeoutMs)
    // Lua GM（lua-gm/run.ts）：面板按扫描结果拼好的代码，桥接上就是 lua.exec；单独的操作名只为权限按「运行时」走
    if (op === 'lua.gm')
      return rpc(card, 'lua.exec', { code: args.code, timeoutMs: args.timeoutMs, world: args.world }, timeoutMs, WRITE)
    return rpc(card, op, args, timeoutMs, WRITE)
  }
  try {
    if (o.job && op !== 'python' && op !== 'lua.gm') {
      const r = await runAsJob(card, op, args, timeoutMs, true)
      if (r.done) return await finish(r.res)
      keepJob(p.id, String(r.res.job), { card, finish, fail })
      return { ...r.res, instance }
    }
    return await finish(await send())
  } catch (e) {
    await fail(e as Error)
    throw e
  }
}

/** 会改东西的请求：过了时限 UE 就不再执行，超时也不叫人直接重试（instances.ts 的 rpc） */
const WRITE = { write: true }

/** 资源搜索：前缀框里贴的磁盘路径、/Game 路径先拆成目录 + 名字（见 asset-query.ts），结果里带上实际搜的位置 */
async function searchAssets(ctx: OpCtx, card: Card, args: Record<string, unknown>, timeoutMs: number) {
  const q = assetQuery(ctx.project, args.prefix, args.path)
  let searched = { path: q.path, prefix: q.prefix }
  let res = await rpc(card, 'assets', { ...args, ...searched }, timeoutMs)
  if (q.fallback && !Number(res.total)) {
    searched = q.fallback
    res = await rpc(card, 'assets', { ...args, ...searched }, timeoutMs)
  }
  return { ...res, searched, instance: { pid: card.pid, kind: card.kind } }
}

/**
 * 在编辑器里执行 Python：代码写成临时文件，用控制台的 py 命令执行（项目要启用引擎自带的 Python Editor Script Plugin），
 * 输出是执行期间的日志（print 进 LogPython）。不给桥接加 Python 模块依赖：没启用这个插件的项目照样能编译桥接。
 * 安全网（python-run.ts）：整段包进编辑器事务，ue_undo 能整次撤回；执行前后比对没保存的包，记下这次改了哪些
 * （UELink 2.29 的 python.run 自己比，看得到用户没记过账的包；旧版由面板前后各查一次）
 */
async function python(card: Card, root: string, code: string, timeoutMs: number) {
  if (!code.trim()) throw new BridgeError(t('没有给 Python 代码'))
  const dir = path.join(root, 'Saved', 'AgentPanel', 'py')
  await mkdir(dir, { recursive: true })
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
  const codeFile = path.join(dir, `code-${stamp}.py`)
  const file = path.join(dir, `run-${stamp}.py`)
  const tx = pythonTxId()
  await writeFile(codeFile, code, 'utf8')
  await writeFile(file, pythonWrapper(codeFile, tx), 'utf8')
  // 控制台命令里路径用正斜杠：反斜杠加引号在 UE 的命令行解析里会被当成转义
  const script = file.replaceAll('\\', '/')
  const dirtyNow = async () =>
    (
      ((await rpc(card, 'asset.dirty', {}, 15000).catch(() => ({}))) as { items?: { package: string }[] }).items ?? []
    ).map((i) => i.package)
  const tracked = !olderVersion(card.bridge || '0.0.0', '2.29.0')
  try {
    const before = tracked ? [] : await dirtyNow()
    const res = tracked
      ? await rpc(card, 'python.run', { file: script }, timeoutMs, WRITE)
      : await rpc(card, 'console', { command: `py "${script}"` }, timeoutMs, WRITE)
    const output = (res.output as string[]) ?? []
    if (output.some((l) => /command not recognized|unknown command/i.test(l) && /\bpy\b/i.test(l)))
      throw new BridgeError(
        t('编辑器不认识 py 命令：项目没有启用 Python Editor Script Plugin（编辑 → 插件里打开后重启编辑器）'),
      )
    const changed = tracked ? ((res.dirtied as string[]) ?? []) : newlyDirty(before, await dirtyNow())
    // 只有真改了包才给事务 id：什么都没改时引擎不留这次事务，ue_undo 也没得撤
    return { output, ...(changed.length && { tx, changed }) } as Record<string, unknown>
  } finally {
    // 超时时 UE 可能还没轮到执行：留着给它读，下次执行前清旧的
    await rm(file, { force: true })
    await rm(codeFile, { force: true })
  }
}
