import { runOp, type OpCtx } from '../ops.ts'
import type { LuaGmItem } from './types.ts'

/**
 * 运行时才挂上的 Lua GM（碰杯 SHIPPING 宏对话复盘 V9，2026-12-01）：有的 GM 不写在扫描的 GM 文件里，
 * 而是模块加载时往 GM 表上挂函数（碰杯测试模块往 GM 系统上挂 Debug_*）。扫描脚本看不到，Agent 以为没有 GM，
 * 就去 ue_lua 手搓。编辑器开着时，沿扫描结果里 GM 所在的表（call 写法里 `表:名字(` / `表.名字(` 的「表」）
 * 用 lua.inspect 列出它和元表链上的函数，扫描没列的补成 source=lua 的条目（标 runtime: true）。
 */

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** GM 挂在哪些表上：从 call 写法里认，`_SP.GMSystem:AddItem({args})` → `_SP.GMSystem` 和分隔符 `:`；没 call 时名字带点的取点前面 */
export function gmTables(items: LuaGmItem[]): { table: string; sep: '.' | ':' }[] {
  const seen = new Map<string, '.' | ':'>()
  for (const it of items) {
    const short = it.name.split(/[.:]/).pop() ?? it.name
    const m = it.call
      ? new RegExp(`([A-Za-z_][\\w.]*)([.:])${esc(short)}\\s*\\(`).exec(it.call)
      : /^([A-Za-z_][\w.]*)([.:])\w+$/.exec(it.name)
    if (m && !seen.has(m[1])) seen.set(m[1], m[2] as '.' | ':')
  }
  return [...seen].slice(0, 3).map(([table, sep]) => ({ table, sep }))
}

interface Fn {
  name: string
  params?: string[]
  vararg?: boolean
  from?: number
}

/** 编辑器开着时补上扫描没列、运行时挂在 GM 表上的函数；拿不到（编辑器没开、旧 UELink）返回空，不报错 */
export async function runtimeGms(ctx: OpCtx, scanned: LuaGmItem[]): Promise<LuaGmItem[]> {
  const known = new Set(scanned.map((i) => i.name.split(/[.:]/).pop()))
  const out: LuaGmItem[] = []
  for (const { table, sep } of gmTables(scanned)) {
    const r = (await runOp(ctx, 'lua.inspect', { path: '', keys: table.split('.'), limit: 1 }, 8000).catch(
      () => undefined,
    )) as { functions?: Fn[] } | undefined
    for (const f of r?.functions ?? []) {
      // 下划线开头的是内部函数，Ctor / 生命周期这些不是 GM
      if (!f.name || known.has(f.name) || /^_|^(Ctor|Initialize|Destroy|OnInit|OnDestroy|new)$/.test(f.name)) continue
      known.add(f.name)
      const params = (f.params ?? []).filter((p) => p !== 'self').map((name) => ({ name, type: 'any' }))
      out.push({
        name: f.name,
        group: '',
        desc: '运行时挂上的（扫描的 GM 文件里没有）；参数按 Lua 表达式原样填，字符串要带引号',
        params,
        file: '',
        line: 0,
        call: `${table}${sep}${f.name}({args})`,
      })
    }
  }
  return out
}
