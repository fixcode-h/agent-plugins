// 子进程和文件流必须接 error 事件。
//
// 起进程：起不来时（没执行权限、要管理员权限、目录不在了、被杀毒软件拦下）Node 不抛异常，
// 而是在子进程对象上发 'error'，没人接就成了未处理异常，整个面板退出、所有正在跑的对话一起断。
// 2026-12-16 Lua GM 扫描、2026-12-23 启动编辑器 / Insights 各中过一次，所以写成检查。
// 规则：各插件 server/ 里直接用 node:child_process 的 spawn（含整个模块引进来写成 cp.spawn 的），返回值要存进变量，并且同一段里 `变量.on('error'` / `once('error'`。
// UE 插件里起「不接输出的程序」用 ue/server/launch/start-process.ts 的 startProcess，不用自己接。
// 确实在别处接了的，那一行写 spawn-ok 和原因
//
// 文件流是同一个道理：磁盘满、没权限、文件刚被别的程序换掉时，错误发在流上，没人接也是整个面板退出（2026-12-23 查出三处）。
// 规则：createWriteStream 要么存进变量并在同一段里接 error，要么直接写在 pipeline(…) 的参数里；
// 不用 `读流.pipe(…)`：读的那头出错不会传过去，读的人接不到，改用 node:stream 的 pipeline。
// 确实接了的，那一行写 stream-ok 和原因
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { maskCode } from './lib/code-scan.mjs'

/** 变量起了以后最多往后看多少个字符找它的 on('error')：再远多半已经不是同一段了 */
const LOOK = 3000
/** 不在面板进程里跑的：出错只影响它自己 */
const OUTSIDE_PANEL = ['gpt-image/server/standalone/', 'ue/server/bp-check/cli.ts']

/** 这次调用的返回值存进了哪个变量；没存返回 undefined */
const savedTo = (code, at) =>
  /([A-Za-z_$][\w$]*)\s*(?::\s*[\w<>[\]| ]+)?=\s*$/.exec(code.slice(Math.max(0, at - 200), at))?.[1]

/** 同一段里有没有接这个变量的 error。事件名是字符串，maskCode 把内容抹掉了，所以在原文里找 */
const handlesError = (src, at, name) =>
  new RegExp(`(?<![\\w.$])${name.replace(/\$/g, '\\$')}\\s*\\.\\s*(on|once)\\(\\s*['"]error['"]`).test(
    src.slice(at, at + LOOK),
  )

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
    const name = savedTo(code, m.index)
    if (!name) {
      out.push({ line, why: '返回的子进程没存下来，接不到 error' })
      continue
    }
    if (!handlesError(src, m.index, name)) out.push({ line, why: `${name} 没有接 error 事件` })
  }
  return out
}

/** 一份源码里没接 error 的文件流：[{ line, why }] */
function unhandledStreams(src) {
  if (!/\bcreate(Read|Write)Stream\b/.test(src)) return []
  const code = maskCode(src)
  const lines = src.split('\n')
  const out = []
  for (const m of code.matchAll(/(?<![\w$.])(?:[\w$]+\.)?createWriteStream\s*\(|\.\s*pipe\s*\(/g)) {
    const line = code.slice(0, m.index).split('\n').length
    if (lines[line - 1].includes('stream-ok')) continue
    if (m[0].startsWith('.')) {
      out.push({ line, why: '用 pipe 接的流，读的那头出错没人接：改用 node:stream 的 pipeline' })
      continue
    }
    // pipeline(读, …, createWriteStream(x))：出错由 pipeline 交给调用方
    if (/\bpipeline\s*\((?:[^;]*,)?\s*$/.test(code.slice(Math.max(0, m.index - 300), m.index))) continue
    const name = savedTo(code, m.index)
    if (!name) out.push({ line, why: 'createWriteStream 的返回值没存进变量，接不到 error' })
    else if (!handlesError(src, m.index, name)) out.push({ line, why: `${name} 没有接 error 事件` })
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
const spawns = []
const streams = []
for (const e of readdirSync(ROOT, { withFileTypes: true })) {
  const server = path.join(ROOT, e.name, 'server')
  if (!e.isDirectory() || !existsSync(path.join(ROOT, e.name, 'plugin.json')) || !existsSync(server)) continue
  for (const f of sources(server)) {
    const rel = path.relative(ROOT, f).replace(/\\/g, '/')
    if (OUTSIDE_PANEL.some((d) => rel.startsWith(d))) continue
    const src = readFileSync(f, 'utf8')
    for (const x of unhandledSpawns(src)) spawns.push(`${rel}:${x.line}：${x.why}`)
    for (const x of unhandledStreams(src)) streams.push(`${rel}:${x.line}：${x.why}`)
  }
}
if (spawns.length)
  console.error(
    `起进程没接 error 事件，起不来时整个面板会退出（UE 插件用 ue/server/launch/start-process.ts 的 startProcess，别的加上 child.on('error', …)）：\n  ${spawns.join('\n  ')}`,
  )
if (streams.length)
  console.error(`文件流没接 error 事件，磁盘满、没权限、文件不在时没人接得住：\n  ${streams.join('\n  ')}`)
if (spawns.length || streams.length) process.exit(1)
