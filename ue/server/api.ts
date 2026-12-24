import { clearLogs, logTail, logTargets, projectState, runMacro, undo } from './actions.ts'
import { watchState } from './state-feed/feed.ts'
import { watchLogs } from './log-tail/feed.ts'
import { detect } from './detect.ts'
import { ensureBackground, launchEditor } from './editor.ts'
import { launchOutcome } from './launch/track.ts'
import { badges } from './badges.ts'
import { stopByUser } from './editor-close/bg-stop.ts'
import { closeInstance } from './editor-close/close.ts'
import { clearHistory } from './history.ts'
import { editFavs, readFavs } from './favorites.ts'
import { editLuaExclude, readLuaExclude } from './uekit/gt-ref/lua-exclude.ts'
import { build, install, uninstall } from './install.ts'
import { cancelJob, getJob } from './jobs.ts'
import { buildProcs } from './build/procs.ts'
import { killBuildProcs, watchBuildProcs } from './build/routes.ts'
import { crashes } from './logs.ts'
import { runOp, type OpCtx } from './ops.ts'
import { matchDanger } from './safety/danger.ts'
import { saveAndWait } from './safety/save.ts'
import { perfRoute } from './perf-api.ts'
import { luaGmRoute } from './lua-gm/api.ts'
import { luaBuildRoute } from './lua-build/api.ts'
import { toolsRoute } from './editor-tools/api-tools.ts'
import { PIE_START_MS } from './editor-tools/map.ts'
import { extRoute } from './uekit/api-ext.ts'
import { luaRoute } from './lua/api.ts'
import { precheck } from './precheck.ts'
import { luaDebugRoute } from './lua-debug/api.ts'
import { DEFAULT_PERMS, getProject, listProjects, patchProject, removeProject, saveProject } from './registry.ts'
import { editingDoc } from './doc-files/write.ts'
import { withUntracked } from './doc-files/untracked.ts'
import { objLibFile, writeObjLib } from './obj-lib/store.ts'
import {
  GM_EVENT,
  gmFile,
  patchLocal,
  pushConsoleHistory,
  pushGmRecent,
  readGm,
  readLocal,
  writeGm,
  type GmRun,
  type LocalState,
} from './store.ts'
import { tableBase } from './gm-custom/table-base.ts'
import { readLuaFns, writeLuaFns } from './uekit/gt-luafn/store.ts'
import { followGm } from './gm-custom/watch.ts'
import { runCustom } from './gm-custom/run.ts'
import type { InstallMode, Target, UeProject } from './types.ts'
import { historyWithLive, undoAll } from './undo.ts'
import { c, json, now, t } from './util.ts'
import { enableFor } from './capability.ts'
import { searchIndexRoute } from './search-index/index.ts'
import { vsDebugRoute } from './vs-debug/api.ts'
import { ocrRoute } from './ocr/install.ts'
import { assetHistory } from './asset-diff/snapshot.ts'
import { assetDiffRoute } from './asset-diff/route.ts'
import { attachDiff, cancelDiff } from './asset-diff/progress.ts'
import { changeSet } from './asset-diff/changeset.ts'
import { restoreAsset } from './asset-diff/restore.ts'
import { propHistory } from './asset-diff/history.ts'
import { explainDiff } from './asset-diff/explain.ts'
import { vcsPending } from './vcs-pending.ts'
import type { PropRef } from '../shared/asset-diff/prop-history.ts'

/**
 * 网页用的接口（挂在 /api/plugins/ue/ 下）。你在网页上的操作记成 actor=user，不受 Agent 权限限制，
 * 但危险命令照样要先在网页上确认（confirmed=true 才执行）。
 */
type Body = Record<string, unknown>

async function body(req: Request): Promise<Body> {
  return ((await req.json().catch(() => ({}))) ?? {}) as Body
}

/** 网页没写超时时等多久：开 PIE 时 UELink 2.29 起会在请求里先把改过的蓝图编一遍，半分钟常常不够，编辑器在忙却报没有回应 */
const opTimeout = (b: Body) => (b.op === 'pie' && (b.args as Body)?.action === 'start' ? PIE_START_MS : 30000)

function userCtx(project: UeProject, b: Body): OpCtx {
  const target = b.target as Target | undefined
  return {
    project,
    actor: { kind: 'user' },
    target:
      target && (target.instance !== undefined && target.instance !== '' ? true : !!target.world) ? target : undefined,
    confirmed: b.confirmed === true,
  }
}

async function register(b: Body) {
  const id = String(b.id ?? '')
  const det = await detect(String(b.path ?? ''), String(b.engineDir ?? ''))
  if (!det.ok) throw new Error(det.error)
  const p: UeProject = {
    id,
    name: String(b.name ?? det.uname),
    root: det.root,
    uproject: det.uproject,
    uname: det.uname,
    engine: det.engine,
    cpp: det.cpp,
    vcs: det.vcs,
    perms: { ...DEFAULT_PERMS, ...((b.perms as UeProject['perms']) ?? {}) },
    gmStore: b.gmStore === 'local' ? 'local' : 'docs',
    engineDir: String(b.engineDir ?? ''),
    buildCmd: '',
    target: { kind: '', world: '' },
    addedAt: now(),
  }
  const mode = b.mode as InstallMode | 'none' | undefined
  const jobs = []
  if (mode === 'local' || mode === 'vcs') {
    jobs.push(await install(p, mode))
    p.install = { mode, version: det.bridge || '', at: now() }
    jobs.push(await build(p))
  }
  await saveProject(p)
  // 按项目生效（插件接口 9）：在 UE 页接入了，就顺手在这个项目的「能力」里打开 UE
  await enableFor(p.id)
  return { project: p, jobs: jobs.map((j) => j.id) }
}

/** 网页的一次请求：这期间改了文件却没记进 P4 的，说明放在返回的 untracked 里，网页统一提示（ue/web/api.ts 的 unwrap） */
export async function handle(req: Request): Promise<Response> {
  const { result: res, untracked } = await withUntracked(() => route(req))
  if (!untracked || !res.headers.get('content-type')?.includes('json')) return res
  return json({ ...((await res.json()) as object), untracked }, res.status)
}

async function route(req: Request): Promise<Response> {
  const url = new URL(req.url)
  const parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent)
  const post = req.method === 'POST'
  try {
    if (parts[0] === 'projects' && parts.length === 1)
      return post ? json(await register(await body(req))) : json({ projects: await listProjects() })
    if (parts[0] === 'detect' && post) {
      const b = await body(req)
      return json(await detect(String(b.path ?? ''), String(b.engineDir ?? '')))
    }
    if (parts[0] === 'jobs' && parts[1] && parts[2] === 'cancel' && post) {
      if (!(await cancelJob(parts[1]))) return json({ error: t('这个作业已经结束了') }, 409)
      return json({ ok: true })
    }
    if (parts[0] === 'jobs' && parts[1]) {
      const job = getJob(parts[1])
      return job ? json(job) : json({ error: t('作业不存在（面板重启后作业记录会清空）') }, 404)
    }
    if (parts[0] === 'ocr') {
      // 设置 → 插件 → UE 的 OCR 一栏（ocr/install.ts）
      const r = await ocrRoute(req.method, parts.slice(1).join('/'))
      if (r) return json(r)
    }
    if (parts[0] !== 'p' || !parts[1]) return json({ error: 'not found' }, 404)

    const project = await getProject(parts[1])
    if (!project) return json({ error: t('这个项目还没有接入 UE 页') }, 404)
    const b = post ? await body(req) : {}
    const ctx = userCtx(project, b)
    const route = parts.slice(2).join('/')
    switch (`${req.method} ${route}`) {
      case 'GET state':
        return json(await projectState(project))
      // 登记 / 取消推送概况（state-feed/feed.ts）：打开着 UE 页、资源查看页、对话侧栏时登记，不再各自定时取
      case 'POST state/watch':
        return json(await watchState(project, String(b.conn ?? ''), b.on !== false))
      case 'POST settings': {
        const patch: Partial<UeProject> = {}
        for (const k of ['perms', 'gmStore', 'buildCmd', 'engineDir', 'target', 'name', 'perfLua'] as const)
          if (k in b) (patch as Record<string, unknown>)[k] = b[k]
        // 旧的「项目里 .agent-panel」不再提供（用户 2026-11-21：GM 的东西默认放 docs 下）
        if ('gmStore' in b) patch.gmStore = b.gmStore === 'local' ? 'local' : 'docs'
        if ('engineDir' in b) {
          const det = await detect(project.root, String(b.engineDir ?? ''))
          // .uproject 坏了认不出引擎：报错，不拿空的盖掉登记里已经认好的
          if (det.broken) throw new Error(det.error)
          patch.engine = det.engine
        }
        return json(await patchProject(project.id, patch))
      }
      case 'POST remove': {
        // 先关后台编辑器再卸载：它占着插件的 DLL；关不成（有没保存的、问不到）时什么都还没动，网页弹框让你选
        const stop = await stopByUser(project, b.discard === true)
        if (!stop.ok) return json(stop)
        if (b.uninstall) await uninstall(project)
        await removeProject(project.id)
        return json({ ok: true })
      }
      case 'POST install': {
        const mode = b.mode === 'vcs' ? 'vcs' : 'local'
        const job = await install(project, mode, typeof b.prerelease === 'string' ? b.prerelease : '')
        const det = await detect(project.root, project.engineDir)
        await patchProject(project.id, { install: { mode, version: det.bridge, at: now() } })
        return json({ job: job.id, build: (await build(project)).id })
      }
      case 'POST uninstall': {
        const job = await uninstall(project)
        await patchProject(project.id, { install: undefined })
        return json({ job: job.id })
      }
      case 'POST build':
        return json({
          job: (
            await build(project, { force: b.force === true, kill: b.kill === true, killStale: b.killStale === true })
          ).id,
        })
      // 这个引擎正在跑的编译进程（面板跟踪的和残留的），网页「编译进程」和编译前的提示用（build/procs.ts）
      case 'GET build-procs':
        return json(await buildProcs(project))
      case 'POST build-procs/kill':
        return json(await killBuildProcs(project, b.pids))
      case 'POST build-procs/watch':
        return json(await watchBuildProcs(project, b.pids))
      // 资源页「版本差异」：版本记录；点开一条记录时才取两边的快照比（asset-diff/snapshot.ts）
      case 'GET asset-history':
        return json(await assetHistory(project, url.searchParams.get('path') ?? ''))
      case 'POST asset-diff':
        return json(await assetDiffRoute(project, b))
      case 'POST asset-diff/cancel':
        return json(cancelDiff(String(b.req ?? '')))
      // 算到一半页面换了推送连接（后台标签页让出、断线重连）：进度接着推给新的那条
      case 'POST asset-diff/attach':
        return json(attachDiff(String(b.req ?? ''), String(b.conn ?? '')))
      // 设计稿「UE资源版本差异-修复与强化」三期：同一提交改的资源、还原到这一版、属性来历、让 Agent 解释
      case 'GET asset-diff/changeset':
        return json(await changeSet(project, url.searchParams.get('change') ?? ''))
      case 'POST asset-diff/restore':
        return json(await restoreAsset(project, String(b.path ?? ''), String(b.rev ?? ''), b.force === true))
      case 'POST asset-prop-history':
        return json(
          await propHistory(project, String(b.path ?? ''), b.ref as PropRef, {
            start: String(b.start ?? 'disk'),
            offset: Number(b.offset) || 0,
            max: Number(b.max) || 20,
          }),
        )
      // 资源页左栏「版本管理」：没提交的资源改动（P4 变更列表 / Git 暂存分组）
      case 'GET vcs-pending':
        return json(await vcsPending(project))
      case 'POST asset-diff/explain':
        return json(await explainDiff(project, b))
      case 'POST op':
        return json(await runOp(ctx, String(b.op), (b.args as Body) ?? {}, Number(b.timeout) || opTimeout(b)))
      case 'POST console': {
        const command = String(b.command ?? '').trim()
        const rule = matchDanger(command, String(c().config().dangerous ?? ''))
        if (rule && !ctx.confirmed) return json({ needConfirm: true, rule })
        await pushConsoleHistory(project.id, command)
        return json(await runOp(ctx, 'console', { command }))
      }
      // 资源页「签出并保存」：和 ue_save 同一条路，先编译、全过才写盘（safety/save.ts）
      case 'POST assets/save':
        return json(
          await saveAndWait(ctx, (b.packages as string[]) ?? [], {
            compile: b.compile !== false,
            ignoreAffected: b.ignoreAffected === true,
          }),
        )
      case 'POST undo':
        return json(await undo(ctx, String(b.id)))
      case 'GET history':
        // 只给最近 1000 条：网页一页看不了更多，文件本身最多留 5000 条；每条带上是否还在生效（能一键撤回）
        return json({ items: await historyWithLive(project) })
      case 'POST undo/all':
        return json(await undoAll(ctx))
      case 'GET badges':
        return json(await badges(ctx, url.searchParams.get('overview') === '1'))
      case 'POST history/clear':
        await clearHistory(project.id)
        return json({ ok: true })
      case 'GET gm':
        // GM 页第一次取时开始盯 gm.json：别人提交后拉下来、手改了也推 gm 事件（gm-custom/watch.ts）
        void followGm(project)
        return json(await readGm(project))
      case 'POST gm':
        return json(await writeGm(project, b))
      case 'GET objlib': {
        // 对象库（GM 对象调用和测试页「对象」页签共用，obj-lib/store.ts）：也开始盯，外面改了推 gm 事件
        void followGm(project)
        const g = await readGm(project)
        return json({ objects: g.objects, objFolders: g.objFolders, file: objLibFile(project) })
      }
      case 'GET gtlua': {
        // GameTest 的 Lua 函数库（uekit/gt-luafn/store.ts）：和 GM 库一起盯，外面改了推 gm 事件
        void followGm(project)
        const r = await readLuaFns(project)
        return json({ ...r.store, file: r.file, ...(r.error ? { error: r.error } : {}) })
      }
      case 'POST gtlua':
        return json(await writeLuaFns(project, b))
      case 'POST objlib': {
        // 和存 gm.json 排同一个队：那边也会写对象列表
        const lib = await editingDoc(gmFile(project), () =>
          writeObjLib(project, gmFile(project), b as Parameters<typeof writeObjLib>[2]),
        )
        c().pages?.push(GM_EVENT, { project: project.id })
        return json(lib)
      }
      case 'GET gm/info':
        // 存在哪（设置页显示），和参数关联表格存相对路径用的根（shared/gm/table-path.ts）
        return json({ file: gmFile(project), table: await tableBase(project) })
      case 'POST gm/custom':
        // 概览「常用」里的自定义 GM：和 ue_gm run source=custom 同一份执行（gm-custom/run.ts）
        return json(
          await runCustom(
            ctx,
            String(b.id ?? ''),
            b.args && typeof b.args === 'object' ? (b.args as Record<string, unknown>) : undefined,
          ),
        )
      case 'POST macro':
        return json(await runMacro(ctx, String(b.id)))
      case 'GET local':
        return json(await readLocal(project.id))
      case 'GET favorites':
        return json(await readFavs(project))
      case 'POST favorites':
        return json(await editFavs(project, b))
      case 'GET gt-ref/lua-exclude':
        return json(await readLuaExclude(project))
      case 'POST gt-ref/lua-exclude':
        return json(await editLuaExclude(project, b))
      case 'POST local':
        return json(await patchLocal(project.id, b as Partial<LocalState>))
      case 'POST local/gm-recent':
        return json(await pushGmRecent(project.id, b as unknown as GmRun))
      case 'POST logs':
        return json(await logTail(ctx, b))
      case 'POST logs/watch':
        return json(watchLogs(project.id, String(b.conn ?? ''), b.on !== false))
      case 'GET logs/targets':
        return json(await logTargets(project))
      case 'POST logs/clear':
        return json(await clearLogs(ctx, (b.pids as number[]) ?? undefined, !!b.backup))
      case 'GET crashes':
        return json({ items: await crashes(project) })
      case 'POST background':
        if (b.action === 'stop') {
          // 里面有没保存的、问不到的：带回去让网页弹框（保存再关、丢掉、强制关闭），带 discard 再来
          return json(await stopByUser(project, b.discard === true))
        }
        {
          // 网页点「启动后台编辑器」：要 30–60 秒，不等它就绪，进度看目标卡；马上能看出的错（编辑器开着、正在编译）等一下直接报
          const starting = ensureBackground(project)
          starting.catch(() => undefined)
          return json(
            await Promise.race([
              starting.then((c) => ({ pid: c.pid })),
              new Promise((r) => setTimeout(() => r({ starting: true }), 3000)),
            ]),
          )
        }
      // 资源页「提交前检查」（precheck.ts）
      case 'POST precheck':
        return json(await precheck(ctx))
      case 'POST editor':
        return json(await launchEditor(project))
      // 跟着启动进度的页面断过线：回来问这一次启动现在怎么样了（完成、失败的推送不会补发）
      case 'GET editor/launch':
        return json(launchOutcome(project.id, Number(url.searchParams.get('startedAt'))))
      // 目标下拉右键「关闭编辑器」：先正常关，没退出再由网页确认后 force 强制结束（editor-close/close.ts）
      case 'POST close-instance':
        return json(await closeInstance(project, Number(b.pid), b.force === true))
      default: {
        // UEKit 扩展（UE 插件、AssetForge、GameTest）的接口在 uekit/api-ext.ts
        const ext = await extRoute(ctx, `${req.method} ${route}`, b, url)
        if (ext instanceof Response) return ext
        if (ext !== undefined) return json(ext)
        // GM 页 Lua 来源（扫描脚本、参数关联、执行）在 lua-gm/api.ts
        const gmLua = await luaGmRoute(ctx, `${req.method} ${route}`, b)
        if (gmLua !== undefined) return json(gmLua)
        // Lua 页「编译」页签的接口在 lua-build/api.ts
        const lb = await luaBuildRoute(ctx, `${req.method} ${route}`, b)
        if (lb !== undefined) return json(lb)
        // 编辑器小工具（连接诊断、配置和 GameplayTag、修复重定向器）的接口在 editor-tools/api-tools.ts
        const tools = await toolsRoute(ctx, `${req.method} ${route}`, b)
        if (tools !== undefined) return json(tools)
        // Lua 页的本机动作（打开 .lua）在 lua/api.ts
        const lua = await luaRoute(ctx, `${req.method} ${route}`, b)
        if (lua !== undefined) return json(lua)
        // Lua 片段（已批准的片段）在 lua-debug/api.ts
        const snippets = await luaDebugRoute(ctx, `${req.method} ${route}`, b)
        if (snippets !== undefined) return json(snippets)
        // 跳转弹窗的本地索引（资源、Lua 模块）在 search-index/
        const idx = await searchIndexRoute(project, `${req.method} ${route}`, url)
        if (idx !== undefined) return json(idx)
        // UE 页「VS 调试」卡片（UEToVS 的调试控制管道）在 vs-debug/api.ts
        const vs = await vsDebugRoute(ctx, `${req.method} ${route}`, b)
        if (vs !== undefined) return json(vs)
        // 性能和内存抓取的接口在 perf-api.ts
        const perf = await perfRoute(ctx, `${req.method} ${route}`, b)
        return perf === undefined ? json({ error: 'not found' }, 404) : json(perf)
      }
    }
  } catch (e) {
    // 出错原样给网页显示（面板硬规则）；开 PIE 被编不过的蓝图拦下时带上名单，网页据此弹「仍然开」的确认
    const broken = (e as { body?: Record<string, unknown> }).body?.brokenBlueprints
    return json({ error: (e as Error).message, ...(Array.isArray(broken) && { brokenBlueprints: broken }) }, 400)
  }
}
