#!/usr/bin/env node
/**
 * 结构检查：大文件和长函数只许变小（面板早就有 scripts/structure-check.mjs 和 file-caps，这个仓库以前没有，
 * 面板重构设计 2026-12-18 的 G13）。只拦「继续变大」和「新出现的」，不逼着一次拆完：
 * - 文件不超过 FILE_MAX 行；已经超过的记在基线里，不许再变长。
 * - 函数不超过 FN_MAX 行；已经超过的记在基线里，不许再变长。
 * 碰到上限就按功能拆成小文件 / 小函数：把职责完整的一块挪出去，不删注释、不合并行凑数。
 *
 *   node scripts/check-structure.mjs            检查（npm run check 会跑）
 *   node scripts/check-structure.mjs --update   变好了以后收紧基线（只降不升；不许手改基线放宽）
 */
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { functionsOf } from './lib/code-scan.mjs'

const FILE_MAX = 1200
const FN_MAX = 300
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const capsFile = path.join(root, 'scripts', 'structure-caps.json')

/** 插件自己写的源码：不算测试、词典、面板接口副本和上游代码的副本（旁边有 VENDORED.md 的目录） */
function sourceFiles() {
  const all = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], { cwd: root, encoding: 'utf8' })
    .split('\n')
    .filter((f) => /\.(ts|tsx|mjs)$/.test(f) && existsSync(path.join(root, f)))
  const vendored = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '*VENDORED.md'], {
    cwd: root,
    encoding: 'utf8',
  })
    .split('\n')
    .filter(Boolean)
    .map((f) => `${path.posix.dirname(f)}/`)
  return all.filter(
    (f) =>
      !/\.test\.tsx?$|(^|\/)locales\/|^sdk\/|^scripts\/sdk-compat\/|\.d\.ts$/.test(f) &&
      !vendored.some((d) => f.startsWith(d)),
  )
}

function measure() {
  const m = { files: {}, functions: {} }
  for (const f of sourceFiles()) {
    const text = readFileSync(path.join(root, f), 'utf8').replace(/\r\n/g, '\n')
    const lines = text.split('\n').length
    if (lines > FILE_MAX) m.files[f] = lines
    const seen = new Map()
    for (const fn of functionsOf(text)) {
      if (fn.lines <= FN_MAX) continue
      const base = `${f}::${fn.name}`
      const k = seen.has(base) ? `${base}#${seen.get(base) + 1}` : base
      seen.set(base, (seen.get(base) ?? 0) + 1)
      m.functions[k] = fn.lines
    }
  }
  return m
}

const sorted = (o) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => a.localeCompare(b)))
const now = measure()

if (process.argv.includes('--update')) {
  const old = existsSync(capsFile) ? JSON.parse(readFileSync(capsFile, 'utf8')) : undefined
  const next = { files: {}, functions: {} }
  for (const kind of ['files', 'functions'])
    for (const [k, n] of Object.entries(now[kind])) {
      // 第一次生成按现状记；之后只降不升，新冒出来的不收进基线
      if (!old) next[kind][k] = n
      else if (old[kind]?.[k] !== undefined) next[kind][k] = Math.min(n, old[kind][k])
    }
  writeFileSync(
    capsFile,
    `${JSON.stringify({ _说明: '大文件和长函数的基线，只许变小：见 scripts/check-structure.mjs', files: sorted(next.files), functions: sorted(next.functions) }, null, 2)}\n`,
  )
  console.log('基线已收紧到现状')
} else {
  const caps = JSON.parse(readFileSync(capsFile, 'utf8'))
  const errors = []
  for (const [f, n] of Object.entries(now.files)) {
    const cap = caps.files[f]
    if (cap === undefined) errors.push(`${f}：${n} 行，超过 ${FILE_MAX} 行。按功能拆成小文件，把职责完整的一块挪进新文件`)
    else if (n > cap) errors.push(`${f}：${n} 行，比基线 ${cap} 行又长了。新代码放进拆出来的文件，这个文件只许变小`)
  }
  for (const [k, n] of Object.entries(now.functions)) {
    const cap = caps.functions[k]
    const [f, name] = k.split('::')
    if (cap === undefined) errors.push(`${f} 的 ${name}：${n} 行，超过 ${FN_MAX} 行。拆成几个函数，共享的变量放进显式的上下文对象传进去`)
    else if (n > cap) errors.push(`${f} 的 ${name}：${n} 行，比基线 ${cap} 行又长了。新逻辑写成单独的函数`)
  }
  if (errors.length) {
    console.error(`结构检查没过（${errors.length} 处）：\n${errors.map((e) => `  ${e}`).join('\n')}`)
    process.exit(1)
  }
  const better =
    Object.keys(caps.files).filter((f) => (now.files[f] ?? 0) < caps.files[f]).length +
    Object.keys(caps.functions).filter((k) => (now.functions[k] ?? 0) < caps.functions[k]).length
  console.log(
    `结构检查通过：超过 ${FILE_MAX} 行的文件 ${Object.keys(now.files).length} 个，超过 ${FN_MAX} 行的函数 ${Object.keys(now.functions).length} 个` +
      (better ? `（有 ${better} 项变好了，跑 node scripts/check-structure.mjs --update 收紧基线）` : ''),
  )
}
