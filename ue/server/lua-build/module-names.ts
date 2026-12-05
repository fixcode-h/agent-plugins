// Lua 模块名的写法对齐（不依赖桥接，单测直接跑）

/** 模块名统一写法（和 UELink 的 NormLuaModule 一样）：UI.BagPanel、UI/BagPanel、/UI/BagPanel.lua 是同一个，不分大小写 */
export const normModule = (m: string) =>
  m
    .trim()
    .replace(/\.lua$/i, '')
    .replace(/[\\/.]+/g, '/')
    .replace(/^\/|\/$/g, '')
    .toLowerCase()

/**
 * 按游戏里已加载的模块名对上：编译这边从文件名算出来的是 UI.BagPanel，项目里 require 的可能是 UI/BagPanel，
 * 以前按原样比较，用斜杠 require 的项目编完自动重载全被当成「还没加载」跳过
 */
export function matchLoaded(wanted: string[], loaded: string[]) {
  const byNorm = new Map(loaded.map((n) => [normModule(n), n]))
  const hit = [...new Set(wanted.map((w) => byNorm.get(normModule(w))).filter((x): x is string => !!x))]
  return { hit, skipped: wanted.length - hit.length }
}

/** 模块名 → 文件（相对脚本目录）：UI.BagPanel、UI/BagPanel 都是 UI/BagPanel.lua */
export const moduleFile = (m: string) =>
  m
    .replace(/\\/g, '/')
    .replace(/\.lua$/i, '')
    .replace(/\./g, '/') + '.lua'

/**
 * 认工具输出里的 `模块名=文件路径`（也认 Tab 分隔）。模块名按要的那几个对（写法不同也算，UI.X 和 UI/X 一样），对不上的行不算；
 * Windows 路径里的盘符冒号不影响（按第一个 = 或 Tab 分）
 */
export function parseSources(output: string, modules: string[], norm: (m: string) => string) {
  const want = new Map(modules.map((m) => [norm(m), m]))
  const out: Record<string, string> = {}
  for (const raw of output.split(/\r?\n/)) {
    const line = raw.trim()
    const m = line.match(/^([^=\t\s]+)\s*[=\t]\s*(.+)$/)
    if (!m) continue
    const name = want.get(norm(m[1]))
    if (name) out[name] = m[2].trim().replace(/^"(.*)"$/, '$1')
  }
  return out
}
