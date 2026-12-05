import { runOp, type OpCtx } from '../ops.ts'
import { parseLuaPath } from '../luapath.ts'
import { out, str } from '../toolkit.ts'
import { mcpText } from '../util.ts'
import { matchLoaded, normModule } from '../lua-build/module-names.ts'
import { fetchReloadSources, moduleFile, reloadToolId } from '../lua-build/reload-tool.ts'
import { changedFiles } from '../lua-build/changes.ts'
import { inProject, luaBuildConfig } from '../lua-build/config.ts'
import { startLuaBuild, waitBuild } from '../lua-build/run.ts'

/**
 * ue_lua 的 2.4 动作（设计稿「UE 插件优化与扩展」二 P0「Lua 改完能验」、四.1）：check / reload / modules / errors / call。
 * 都是 UELink 2.4 的新操作，旧桥接调到时 runOp 原样报「没有这个操作，更新 UELink」。
 * Agent 的循环：改文件 → check → reload → 触发（ue_gm / call）→ errors 看有没有新报错
 */
export const LUA_DEV_ACTIONS = ['check', 'reload', 'modules', 'errors', 'call'] as const

const list = (v: unknown) => (Array.isArray(v) ? v.map(String) : v ? [String(v)] : [])

export async function luaDevAction(a: Record<string, unknown>, ctx: OpCtx) {
  switch (a.action) {
    case 'check': {
      const files = list(a.files)
      if (!files.length && !a.code) return mcpText('check 要给 files（.lua 文件路径，相对项目目录）或 code', true)
      return out(await runOp(ctx, 'lua.check', { files, ...(a.code ? { code: str(a.code) } : {}) }, 60000))
    }
    case 'reload':
      return out(await luaReloadAction(a, ctx))
    case 'modules': {
      // 默认只回改过还没重载的：全量模块表可能上千个，Agent 要的是「哪些该重载」
      const r = (await runOp(ctx, 'lua.modules', { filter: str(a.filter), limit: 2000 })) as {
        items?: { stale?: boolean }[]
        total?: number
        stale?: number
        root?: string
      }
      const items = r.items ?? []
      const shown = a.all || a.filter ? items.slice(0, 200) : items.filter((m) => m.stale)
      return out({ total: r.total, stale: r.stale, root: r.root, items: shown })
    }
    case 'errors':
      return out(
        await runOp(ctx, 'lua.errors', {
          since: Number(a.since) || 0,
          limit: Math.min(Number(a.limit) || 20, 100),
          clear: !!a.clear,
        }),
      )
    case 'call': {
      const keys = parseLuaPath(str(a.lua))
      if (!keys.length) return mcpText('call 要给 lua（函数路径，例如 BagSystem.AddItem）', true)
      const timeoutMs = Math.min(Math.max(Number(a.timeoutMs) || 10000, 100), 60000)
      return out(
        await runOp(
          ctx,
          'lua.call',
          { path: a.path ?? '', keys, self: !!a.self, args: Array.isArray(a.args) ? a.args : [], timeoutMs },
          timeoutMs + 10000,
        ),
      )
    }
    default:
      return undefined
  }
}

/**
 * ue_find kind=lua：绑了 Lua 的对象（lua.objects）；给了模块名时再找这个 Lua 类的纯 Lua 实例（lua.instances，UELink 2.20 起，
 * 用户 2026-11-21：Lua 框架自己 new 的表也要能找到）。旧 UELink 没有 lua.instances 时只回绑定对象
 */
export async function findLua(a: Record<string, unknown>, ctx: OpCtx, limit: number) {
  const bound = await runOp(ctx, 'lua.objects', { class: a.class, prefix: a.prefix, module: a.module, limit })
  const module = str(a.module).trim()
  if (!module || a.class || a.prefix) return bound
  const pure = await runOp(ctx, 'lua.instances', { module, limit }, 60000).catch((e: Error) =>
    /lua\.instances/.test(e.message) ? undefined : { error: e.message },
  )
  return pure ? { ...bound, pure } : bound
}

/**
 * ue_lua action=reload（用户 2026-12-05 报 reload 不生效）：
 * - 模块名先按游戏里已加载的对上（UI.BagPanel 和 UI/BagPanel 是同一个）：桥接按原样 require，名字写法不对会另加载一份新的，旧对象照跑旧代码；
 * - 设置里挂了「重载取脚本」工具：先跑它拿到每个模块要加载的文件，再按 sources 交给 UELink 加载；
 * - 没挂、但选了增量编译工具且这些文件改过还没编（luac 项目：require 经 package.searchers 加载的是 luac，不编等于加载旧代码）：
 *   先增量编译这些文件，编完照样重载，回编译结果；
 * - 其余直接 lua.reload
 */
async function luaReloadAction(a: Record<string, unknown>, ctx: OpCtx) {
  const asked = list(a.modules)
  if (!asked.length && !a.changed) throw new Error('reload 要给 modules（模块名）或 changed=true')
  const m = (await runOp(ctx, 'lua.modules', { limit: 2000 }).catch(() => undefined)) as
    | { items?: { name: string; stale?: boolean }[] }
    | undefined
  let modules = asked
  if (m?.items) {
    const loaded = new Set(m.items.map((x) => normModule(x.name)))
    const missing = asked.filter((x) => !loaded.has(normModule(x)))
    if (missing.length)
      throw new Error(
        `这些模块游戏里还没加载（package.loaded 里没有），不用重载，用到时会读新文件：${missing.join(', ')}。名字不确定时 action=modules filter=文件名 查`,
      )
    modules = matchLoaded(
      asked,
      m.items.map((x) => x.name),
    ).hit
    if (a.changed) modules = [...new Set([...modules, ...m.items.filter((x) => x.stale).map((x) => x.name)])]
  }
  const p = ctx.project
  if (reloadToolId(p)) {
    if (!modules.length) throw new Error('没有改过还没重载的模块：刚改过的文件要生效，用 modules 指名重载')
    const f = await fetchReloadSources(p, modules, normModule)
    if (!f.ok) throw new Error(`重载取脚本工具 ${f.tool} 失败（${f.error ?? ''}）：${f.output || '没有输出'}`)
    return runOp(ctx, 'lua.reload', { modules, sources: f.sources }, 60000)
  }
  const cfg = luaBuildConfig(p)
  if (cfg.incrementalTool && modules.length) {
    const changed = new Set((await changedFiles(p, inProject(p, cfg.scriptDir))).files.map((x) => x.path.toLowerCase()))
    const toBuild = modules.map(moduleFile).filter((f) => changed.has(f.toLowerCase()))
    if (toBuild.length) {
      const run = await startLuaBuild(ctx, 'incremental', toBuild, { reload: true })
      const r = await waitBuild(p.id, run.id, 60000)
      return {
        note: '这些文件改过还没编（项目加载的是编译产物），先跑了增量编译，编完自动重载；结果看 reload',
        compiled: toBuild,
        status: r?.status,
        errors: r?.errors.slice(0, 10).map((e) => `${e.file}:${e.line}: ${e.message}`),
        logFile: r?.logFile,
        reload: r?.reload,
        ...(r?.status === 'running'
          ? { job: run.id, next: '还在编：ue_lua action=compile job=上面的编号 接着等' }
          : {}),
      }
    }
  }
  return runOp(ctx, 'lua.reload', modules.length ? { modules } : { changed: true }, 60000)
}
