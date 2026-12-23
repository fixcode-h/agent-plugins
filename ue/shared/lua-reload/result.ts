/**
 * UELink lua.reload 的回包（UEKit docs/protocol.md）怎么读：编完自动重载（服务端）和 Lua 页的重载按钮（网页）用同一份，
 * 判断「成功了但没生效」「堆太大没换完」两边说法才一致。文字各自翻译，这里只出数据
 */
export interface LuaReloadItem {
  module: string
  ok: boolean
  mode?: string
  error?: string
  /** UELink 2.27：和已加载的不一样的函数数，0 = 加载回来的还是旧代码 */
  changed?: number
  /** UELink 2.28：接回旧表的新表数 */
  tables?: number
}

export interface LuaReloadRes {
  items?: LuaReloadItem[]
  failed?: number
  /** 这次重载用了多久（UELink 2.28，在游戏线程上） */
  ms?: number
  /** 换旧引用走的那一遍 Lua 堆（UELink 2.28）：truncated = 堆太大没走完，可能还有旧引用 */
  walk?: { nodes?: number; ms?: number; truncated?: boolean }
  /** 哪些状态保留、哪些重置 */
  note?: string
}

export function reloadOutcome(r: LuaReloadRes) {
  const items = r.items ?? []
  const ok = items.filter((x) => x.ok)
  return {
    done: ok.map((x) => x.module),
    failed: items.filter((x) => !x.ok),
    /** 加载回来的和原来一模一样：luac 项目没编、或文件改错了 */
    same: ok.filter((x) => x.changed === 0).map((x) => x.module),
    truncated: r.walk?.truncated === true,
    ...(typeof r.ms === 'number' ? { ms: r.ms } : {}),
  }
}
