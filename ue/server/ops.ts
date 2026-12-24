import { offlineClasses, offlineRows } from './catalog/classes.ts'
import { classIndex } from './catalog/class-index.ts'
import { assetChildren } from './asset-folders.ts'
import { assetQuery } from './asset-query.ts'
import { autoBackground, ensureBackground, noBackgroundMsg } from './editor.ts'
import { editorStartingWhy } from './launch/bg-guard.ts'
import { ask } from './ask.ts'
import { BridgeError, liveCards, olderVersion, pickOne, rpc, type Card } from './instances.ts'
import type { ExternalOrigin, PluginConfirm } from '../../sdk/server.ts'
import { dangerGrant, withGrant } from './confirm-grants.ts'
import { guardOutside } from './external/guard.ts'
import { isBatchArgs, keepJob, runAsJob } from './long-ops.ts'
import { describe } from './op-describe.ts'
import { dryRunNeeds, isLevelPath, kindOf, wantsAssets } from './op-kind.ts'
import { dangerIn } from './safety/danger.ts'
import { oldEditNote } from './safety/old-bridge.ts'
import { noteOwner } from './safety/owners.ts'
import { guardOldRevert, guardRevert } from './safety/others.ts'
import { checkPerms } from './safety/perms.ts'
import { backgroundFor, itemPaths, packageOf, targetKind } from './safety/targets.ts'
import { writeOp } from './safety/write-op.ts'
import { FORGE_DISK_OPS, forgeFromDisk } from './uekit/forge-disk.ts'
import { GT_DISK_OPS, gtFromDisk } from './uekit/gt-disk.ts'
import { GT_REF_OPS, gtRefOp } from './uekit/gt-ref/ops.ts'
import { ensureLuaConfig } from './lua/settings.ts'
import type { Actor, Target, UeProject } from './types.ts'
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
  /** 这次操作是在撤回操作记录里的哪一条（actions.ts 的 undo） */
  undoOf?: string
  /** 面板外的 Agent 调的（面板插件接口 25）：没有对话，确认问到那个 Agent 自己的窗口里 */
  origin?: ExternalOrigin
  /** 面板外的 Agent 在哪个目录里开的：和 UE 项目根不一定是同一个（项目规则可能写在上一级） */
  cwd?: string
  /** 盯着作业等的时候最多等多少毫秒（同上）；没有就照各工具自己的默认 */
  waitMs?: number
}

/** 没写等多久时等多久：工具自己的默认，和这次调用等得起的取小的 */
export const defaultWait = (ctx: Pick<OpCtx, 'waitMs'>, ms: number) => Math.min(ms, ctx.waitMs ?? ms)

async function chooseCard(ctx: OpCtx, op: string, args: Record<string, unknown>): Promise<Card> {
  const cards = await liveCards(ctx.project.root)
  const target = ctx.target ?? { instance: ctx.project.target.kind || undefined }
  const assets = wantsAssets(op, args)
  // 运行时操作只发给有游戏世界的进程；资源操作谁都行，编辑器没开时起后台编辑器
  const live = cards.filter((x) => x.kind !== 'background')
  const bg = assets && backgroundFor(cards, ctx.target)
  if (bg) return bg
  if (assets && !live.length && !(ctx.target?.instance && ctx.target.instance !== 'background')) {
    // 编辑器开着但没写名片（UELink 没加载、开的是另一份工程、还在加载）：先说这个，别让人去起后台编辑器
    // （用户 2026-11-24：编辑器明明开着，却提示要启动后台编辑器）
    const busy = await editorStartingWhy(ctx.project).catch(() => undefined)
    if (busy) throw new BridgeError(busy)
    if (!autoBackground()) throw new BridgeError(noBackgroundMsg())
    return ensureBackground(ctx.project)
  }
  // 开着两个编辑器时不替 Agent 悄悄选一个：选错了改的是另一个工程窗口。网页上你看得到选的是谁，照旧
  const card = await pickOne(cards, target.instance ? target : undefined, {
    excludeBackground: !assets,
    strict: ctx.actor.kind === 'agent',
  })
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
      // 面板外：开头的窗口里已经写着同一条命令、用户点了同意的，不再问第二遍
      command: hit.what,
    }),
  )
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
  await guardOutside(ctx, op, args)
  await guardDanger(ctx, op, args)
  if (op === 'asset.revert') await guardRevert(ctx, args)
  // 关卡里的对象：是在改编辑器打开的关卡，还是在改运行中的游戏，选定进程才知道，权限到那时再查
  // 批量的也一样：以前只认单个，改一批关卡里的灯绕过了资源的只读设置，改完也不算这个对话改的
  const paths = isBatchArgs(args) ? itemPaths(args) : [String(args.path ?? '')]
  const maybeLevel = op === 'set' && !args.dryRun && paths.some(isLevelPath)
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
      `没有执行：这个 UE 进程的 UELink 是 ${card.bridge || '很旧的版本'}，还不认这个操作的演练，发过去会直接真改。在 UE 页「UE 插件」升级到 ${needs} 并重新编译，或去掉 dryRun 真改（${
        // 旧版的 datatable.rows 不带撤销信息，真改了只能放弃整个包，不能劝 Agent 去试
        op === 'datatable.rows' ? '这一版真改后 ue_undo 撤不回，没把握就先升级' : '真改后能 ue_undo 撤回'
      }）`,
    )
  if (maybeLevel) {
    // 一批里还有别的世界的对象：两档权限都要过
    if (card.kind !== 'editor' || !paths.every(isLevelPath)) await checkPerms(ctx, op, 'runtime', args)
    if (card.kind === 'editor') await checkPerms(ctx, op, (kind = 'asset'), args)
  }
  if (op === 'asset.revert') await guardOldRevert(ctx, card, args)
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
  const note = oldEditNote(card, op, args)
  const done = (x: Record<string, unknown>) => {
    // 蓝图演练取消后，连带弄脏的（子蓝图、没退干净的它自己）还是没保存的状态（UELink 2.29 报出来）：
    // 记到这个对话名下，不然收尾时没人提醒，换地图、关后台编辑器被它拦住也不知道是谁弄的
    if (op === 'bp.edit' && ctx.actor.kind === 'agent' && Array.isArray(x.dirtied))
      noteOwner(ctx, x.dirtied.map(packageOf))
    return { ...x, ...(note && { note: [x.note, note].filter(Boolean).join('\n') }), instance }
  }
  if (!job) return done(await rpc(card, op, args, timeoutMs))
  const r = await runAsJob(card, op, args, timeoutMs)
  if (r.done) return done(r.res)
  keepJob(ctx.project.id, String(r.res.job), { card, finish: async (x) => done(x), fail: async () => {} })
  return { ...r.res, instance }
}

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
