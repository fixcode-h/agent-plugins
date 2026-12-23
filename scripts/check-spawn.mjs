// 起进程必须接 error 事件：起不来时（没执行权限、要管理员权限、目录不在了、被杀毒软件拦下）Node 不抛异常，
// 而是在子进程对象上发 'error'，没人接就成了未处理异常，整个面板退出、所有正在跑的对话一起断。
// 2026-12-16 Lua GM 扫描、2026-12-23 启动编辑器 / Insights 各中过一次，所以写成检查。
// 规则：各插件 server/ 里直接用 node:child_process 的 spawn（含整个模块引进来写成 cp.spawn 的），返回值要存进变量，并且同一段里 `变量.on('error'` / `once('error'`。
// UE 插件里起「不接输出的程序」用 ue/server/launch/start-process.ts 的 startProcess，不用自己接。
// 确实在别处接了的，那一行写 spawn-ok 和原因
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { maskCode } from './lib/code-scan.mjs'

/** 变量起了以后最多往后看多少个字符找它的 on('error')：再远多半已经不是同一段了 */
const LOOK = 3000
/** 不在面板进程里跑的：起不来只影响它自己 */
const OUTSIDE_PANEL = ['gpt-image/server/standalone/']

/** 一份源码里没接 error 的 spawn：[{ line, why }] */
function unhandledSpawns(src) {
  const names = importedSpawn(src)
  if (!names.length) return []
  const code = maskCode(src)
  const lines = src.split('\n')
  const out = []
  const call = names.map((n) => n.replace(/[.$]/g, '\\$&')).join('|')
  for (const m of code.matchAll(new RegExp(`(?<![\\w.$])(${call})\\s*\\(`, 'g'))) {
    const line = code.slice(0, m.index).split('\n').length
    if (lines[line - 1].includes('spawn-ok')) continue
    const name = /([A-Za-z_$][\w$]*)\s*(?::\s*[\w<>[\]| ]+)?=\s*$/.exec(
      code.slice(Math.max(0, m.index - 200), m.index),
    )?.[1]
    if (!name) {
      out.push({ line, why: '返回的子进程没存下来，接不到 error' })
      continue
    }
    // 事件名是字符串，maskCode 把内容抹掉了，所以在原文里找
    const after = src.slice(m.index, m.index + LOOK)
    if (!new RegExp(`(?<![\\w.$])${name.replace(/\$/g, '\\$')}\\s*\\.\\s*(on|once)\\(\\s*['"]error['"]`).test(after))
      out.push({ line, why: `${name} 没有接 error 事件` })
  }
  return out
}

/** 从 node:child_process 引进来的 spawn 在这份文件里怎么写（含 as 改名、整个模块引进来的 cp.spawn） */
function importedSpawn(src) {
  const out = []
  for (const m of src.matchAll(/import\s*(?:type\s*)?\{([^}]*)\}\s*from\s*['"](?:node:)?child_process['"]/g))
    for (const part of m[1].split(',')) {
      const x = /^\s*spawn(?:\s+as\s+([\w$]+))?\s*$/.exec(part)
      if (x) out.push(x[1] ?? 'spawn')
    }
  for (const m of src.matchAll(/import\s+(?:\*\s*as\s+)?([\w$]+)\s+from\s*['"](?:node:)?child_process['"]/g))
    out.push(`${m[1]}.spawn`)
  return out
}

function* sources(dir) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules') continue
    const p = path.join(dir, e.name)
    if (e.isDirectory()) yield* sources(p)
    else if (/\.ts$/.test(e.name) && !/\.(test|d)\.ts$/.test(e.name)) yield p
  }
}

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const errors = []
for (const e of readdirSync(ROOT, { withFileTypes: true })) {
  const server = path.join(ROOT, e.name, 'server')
  if (!e.isDirectory() || !existsSync(path.join(ROOT, e.name, 'plugin.json')) || !existsSync(server)) continue
  for (const f of sources(server)) {
    const rel = path.relative(ROOT, f).replace(/\\/g, '/')
    if (OUTSIDE_PANEL.some((d) => rel.startsWith(d))) continue
    for (const x of unhandledSpawns(readFileSync(f, 'utf8'))) errors.push(`${rel}:${x.line}：${x.why}`)
  }
}
if (errors.length) {
  console.error(
    `起进程没接 error 事件，起不来时整个面板会退出（UE 插件用 ue/server/launch/start-process.ts 的 startProcess，别的加上 child.on('error', …)）：\n  ${errors.join('\n  ')}`,
  )
  process.exit(1)
}
