import { runOp, type OpCtx } from '../ops.ts'
import { t } from '../util.ts'
import { matchLoaded, normModule } from './module-names.ts'
import { fetchReloadSources, reloadToolId } from './reload-tool.ts'

export { matchLoaded, normModule }

/**
 * 编完自动重载（设计稿四.4「编完自动重载」）：调桥接的 lua.reload（UELink 2.4，项目侧 SetReloader 接入点 + require 兜底）；
 * 设置里挂了「重载取脚本」工具时先跑它拿到文件，按 sources 交给 lua.reload（UELink 2.27）。
 * 只重载这次编过、而且游戏里已经加载了的模块：没加载的模块用到时自然读新文件，用 require 兜底去重载反而会提前加载它、跑它的初始化。
 * UE 没开、桥接旧没有这个操作时不算编译失败，把原因写进输出，用户看得到（面板硬规则：错误一律显示）
 */
interface ReloadItem {
  module: string
  ok: boolean
  mode?: string
  error?: string
  /** UELink 2.27：和已加载的不一样的函数数，0 = 加载回来的还是旧代码 */
  changed?: number
}

export async function reloadModules(ctx: OpCtx, modules: string[]) {
  try {
    let wanted = [...new Set(modules)]
    let skipped = 0
    try {
      const m = (await runOp(ctx, 'lua.modules', { limit: 5000 })) as { items?: { name: string }[] }
      const r = matchLoaded(
        wanted,
        (m.items ?? []).map((x) => x.name),
      )
      skipped = r.skipped
      wanted = r.hit
    } catch {
      // 列不出模块（桥接旧、UE 没开）时照原样交下去：重载工具自己连得上游戏时照样能用，桥接那边由它报不支持
    }
    if (!wanted.length)
      return { ok: true, modules: [], message: t('编过的 {n} 个模块游戏里都还没加载，不用重载', { n: skipped }) }
    let sources: Record<string, string> | undefined
    if (reloadToolId(ctx.project)) {
      const f = await fetchReloadSources(ctx.project, wanted, normModule)
      if (!f.ok)
        return {
          ok: false,
          modules: [],
          message: t('重载取脚本工具 {tool} 失败：{msg}', { tool: f.tool, msg: f.error ?? '' }),
        }
      sources = f.sources
    }
    const r = (await runOp(ctx, 'lua.reload', { modules: wanted, ...(sources ? { sources } : {}) }, 60000)) as {
      items?: ReloadItem[]
      note?: string
    }
    const items = r.items ?? []
    const done = items.filter((x) => x.ok).map((x) => x.module)
    const failed = items.filter((x) => !x.ok)
    // 加载回来的和原来一模一样（UELink 2.27 的 changed=0）：luac 项目没编、或文件改错了，明说，不让人以为生效了
    const same = items.filter((x) => x.ok && x.changed === 0).map((x) => x.module)
    const tail = [
      skipped ? t('{n} 个没加载的跳过', { n: skipped }) : '',
      same.length
        ? t('{n} 个模块加载回来的和原来一模一样，改动没进去：{list}', { n: same.length, list: same.join(', ') })
        : '',
      r.note ?? '',
    ].filter(Boolean)
    const message = failed.length
      ? t('重载了 {n} 个模块，{m} 个失败：{list}', {
          n: done.length,
          m: failed.length,
          list: failed.map((f) => `${f.module}（${f.error ?? ''}）`).join('；'),
        })
      : t('已重载 {n} 个模块：{list}', { n: done.length, list: done.join(', ') })
    return { ok: !failed.length, modules: done, message: [message, ...tail].join('。') }
  } catch (e) {
    return { ok: false, modules: [], message: t('没有自动重载：{msg}', { msg: (e as Error).message }) }
  }
}
