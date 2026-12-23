// 单测：每个插件目录里的 *.test.ts 自动找、全都跑，不手写清单（以前 UE 的清单写在 release.yml 里，170 个文件漏了 60 个，
// 有一个一直失败也没人知道）。
// 先 npm run panel 准备好 .panel；插件里没有的模块从 .panel 取（scripts/lib/panel-hooks.mjs）。
// 工作目录：照面板源码布局放文件的插件（目录里的 tsconfig.json 引用了 ../.panel）是插件目录，测试里按 'shared/…' 读文件的写法
// 和在面板里一样；别的（ue）是仓库根。
// 用法：node scripts/test.mjs [插件 id] [测试文件（相对插件目录或仓库根）…]
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const panel = path.join(ROOT, '.panel')
if (!existsSync(path.join(panel, 'node_modules', 'tsx'))) {
  console.error('.panel 没准备好（要有面板源码和它的 node_modules）：先跑 npm run panel')
  process.exit(1)
}

function walk(dir, out = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules') continue
    const f = path.join(dir, e.name)
    if (e.isDirectory()) walk(f, out)
    else if (/\.test\.tsx?$/.test(e.name)) out.push(f)
  }
  return out
}

const [only, ...picked] = process.argv.slice(2)
const plugins = readdirSync(ROOT, { withFileTypes: true })
  .filter((e) => e.isDirectory() && (!only || e.name === only) && existsSync(path.join(ROOT, e.name, 'plugin.json')))
  .map((e) => e.name)
if (!plugins.length) {
  console.error(only ? `没有 ${only} 这个插件（要有 ${only}/plugin.json）` : '没找到插件')
  process.exit(1)
}

/** 照面板源码布局放文件的插件：在插件目录里跑 */
function panelLayout(dir) {
  const ts = path.join(dir, 'tsconfig.json')
  return existsSync(ts) && readFileSync(ts, 'utf8').includes('../.panel')
}

let failed = 0
for (const id of plugins) {
  const dir = path.join(ROOT, id)
  const cwd = panelLayout(dir) ? dir : ROOT
  const files = picked.length
    ? picked.map((f) => [dir, ROOT].map((d) => path.resolve(d, f)).find((x) => existsSync(x)) ?? path.resolve(dir, f))
    : ['server', 'web', 'shared'].map((d) => path.join(dir, d)).flatMap((d) => (existsSync(d) ? walk(d) : []))
  if (!files.length) continue
  console.log(`${id}：${files.length} 个测试文件`)
  const r = spawnSync(
    process.execPath,
    [
      '--import',
      path.join(ROOT, 'scripts/lib/panel-register.mjs'),
      '--test',
      '--test-reporter=dot',
      '--test-reporter-destination=stdout',
      ...files.map((f) => path.relative(cwd, f)),
    ],
    { cwd, stdio: 'inherit', env: { ...process.env, AGENT_PLUGIN_PANEL: panel, AGENT_PLUGIN_DIR: dir } },
  )
  if (r.status !== 0) failed++
}
process.exit(failed ? 1 : 0)
