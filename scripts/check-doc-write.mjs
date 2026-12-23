// UE 插件写项目文档根（gm.json、收藏、GameTest 脚本、AssetForge 配置……团队共用、进版本管理的）只走 ue/server/doc-files/：
// P4 里没签出的文件是只读的，直接 writeFile 用户点保存只会报 EACCES，新文件也不进变更列表；改名、删除不记进 P4，库里还是旧的。
// 2026-12-23 以前十几个存盘点各写各的，只有三处记得签出。
// 规则：ue/server 里拿得到文档根路径的文件（调了下面 DOC_PATH 里的函数），和 GameTest、AssetForge 两块的全部文件，
// 不许直接用 node:fs 的写、改名、删除，也不许用 util.ts 的 writeJson / writeText；
// 写的确实是本机文件（插件数据目录、Saved）时，行尾写 doc-write-ok 和写到哪
import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { maskCode } from './lib/code-scan.mjs'

/** 给出文档根里路径的函数：调了它的文件才可能写到文档根 */
const DOC_PATH =
  /\b(docsRoot|legacyDocsRoot|ueDocFile|docsSubDir|gmFile|objLibFile|luaFnFile|storeDir|scenarioRoot|scenarioFile|forgeConfigRoot|insideProject|libPath)\s*\(/
/** 这两块常把算好的路径当参数传来传去，看不出是不是文档根，整块都查 */
const DOC_DIRS = /^uekit\/(gt-|forge-)/
/** 入口自己 */
const ENTRY = /^doc-files\//

const FS_WRITES = new Set(
  ['writeFile', 'appendFile', 'rename', 'rm', 'unlink', 'copyFile', 'cp', 'createWriteStream'].flatMap((n) => [
    n,
    `${n}Sync`,
  ]),
)
const UTIL_WRITES = new Set(['writeJson', 'writeText'])

/** 这份文件里会直接写盘的名字：从 node:fs 引的写函数（含 as 改名、整个模块引进来的 fs.writeFile）和 util.ts 的两个 */
function writers(src) {
  const out = []
  for (const m of src.matchAll(/import\s*\{([^}]*)\}\s*from\s*['"]([^'"]+)['"]/g)) {
    const set = /^(node:)?fs(\/promises)?$/.test(m[2])
      ? FS_WRITES
      : /(^|\/)util\.ts$/.test(m[2])
        ? UTIL_WRITES
        : undefined
    if (!set) continue
    for (const part of m[1].split(',')) {
      const x = /^\s*([\w$]+)(?:\s+as\s+([\w$]+))?\s*$/.exec(part)
      if (x && set.has(x[1])) out.push(x[2] ?? x[1])
    }
  }
  for (const m of src.matchAll(/import\s+(?:\*\s*as\s+)?([\w$]+)\s+from\s*['"](?:node:)?fs(?:\/promises)?['"]/g))
    out.push(...[...FS_WRITES].map((n) => `${m[1]}.${n}`))
  return out
}

/** 一份源码里绕过入口的写法：[{ line, name }] */
function rawDocWrites(rel, src) {
  if (ENTRY.test(rel)) return []
  const code = maskCode(src)
  if (!DOC_DIRS.test(rel) && !DOC_PATH.test(code)) return []
  const names = writers(src).map((n) => n.replace(/[.$]/g, '\\$&'))
  if (!names.length) return []
  const lines = src.split('\n')
  const masked = code.split('\n')
  const use = new RegExp(`(?<![\\w.$])(${names.join('|')})(?![\\w$])`)
  const out = []
  let importing = false
  masked.forEach((l, i) => {
    // import 语句本身不算（可能分几行写）
    if (/^import\b/.test(l)) importing = true
    const hit = importing ? null : use.exec(l)
    if (importing && /\bfrom\b/.test(l)) importing = false
    if (hit && !lines[i].includes('doc-write-ok')) out.push({ line: i + 1, name: hit[1] })
  })
  return out
}

function* sources(dir) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) yield* sources(p)
    else if (/\.ts$/.test(e.name) && !/\.(test|d|gen)\.ts$/.test(e.name)) yield p
  }
}

const SERVER = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'ue', 'server')
const errors = []
for (const f of sources(SERVER)) {
  const rel = path.relative(SERVER, f).replace(/\\/g, '/')
  for (const x of rawDocWrites(rel, readFileSync(f, 'utf8'))) errors.push(`ue/server/${rel}:${x.line}：${x.name}`)
}
if (errors.length) {
  console.error(
    `写项目文档根要走 ue/server/doc-files/（存盘 writeDocFile / writeDocJson，改名 moveDocPath，删除 removeDocPath），P4 才会签出、记进变更列表；写的是本机文件就在行尾写 doc-write-ok 和写到哪：\n  ${errors.join('\n  ')}`,
  )
  process.exit(1)
}
