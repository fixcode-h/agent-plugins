// sdk/ 是面板插件接口的副本，以前全靠人记得同步。有 .panel（面板源码，npm run panel 准备）时核对四件事：
// 1. sdk/host-modules.json 和面板 shared/plugins/host-modules.json 一样（构建脚本按它把 import 接到面板）；
// 2. 各插件清单的 api 不超过面板的 PLUGIN_API（超过的面板直接拒装）；
// 3. sdk/server.ts 的类型和面板 server/plugins/sdk.ts 严格一样（scripts/sdk-compat/server.ts，tsc 检查）；
// 4. ue 手写的面板模块声明 ue/server/panel-modules.d.ts 和面板真实的导出对得上（scripts/lib/panel-modules.mjs）：
//    面板改了只有 ue 在用的函数的参数时，类型检查、构建、单测都照样过，到用户机器上才出错。
// 没有 .panel 时跳过并说明：CI 每次都先 npm run panel，所以发版前一定会查。
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { panelModuleProblems } from './lib/panel-modules.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const PANEL = path.join(ROOT, '.panel')
if (!existsSync(path.join(PANEL, 'shared', 'plugins', 'host-modules.json'))) {
  console.log('没有 .panel，跳过 SDK 副本核对（npm run panel 准备后再查）')
  process.exit(0)
}
const errors = []
const read = (f) => readFileSync(f, 'utf8')

const mine = JSON.parse(read(path.join(ROOT, 'sdk', 'host-modules.json')))
const theirs = JSON.parse(read(path.join(PANEL, 'shared', 'plugins', 'host-modules.json')))
if (JSON.stringify(mine) !== JSON.stringify(theirs))
  errors.push('sdk/host-modules.json 和面板 shared/plugins/host-modules.json 不一样：把面板那份复制过来')

const api = Number(/export const PLUGIN_API = (\d+)/.exec(read(path.join(PANEL, 'shared', 'plugins', 'types.ts')))?.[1])
for (const d of readdirSync(ROOT, { withFileTypes: true })) {
  const f = path.join(ROOT, d.name, 'plugin.json')
  if (!d.isDirectory() || !existsSync(f)) continue
  const m = JSON.parse(read(f))
  if ((m.api ?? 1) > api) errors.push(`${m.id}：清单 api 是 ${m.api}，面板的 PLUGIN_API 只有 ${api}`)
}

try {
  execFileSync(
    process.execPath,
    [path.join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc'), '--noEmit', '-p', 'scripts/sdk-compat'],
    { cwd: ROOT, stdio: 'pipe' },
  )
} catch (e) {
  errors.push(
    `sdk/server.ts 和面板 server/plugins/sdk.ts 的类型不一样（下面报错的那一行就是要同步的类型）：\n${String(e.stdout)}`,
  )
}

// 面板组件的类型要用到它的依赖（React、lucide……），没装依赖时核对不了，说明一句
const deps = existsSync(path.join(PANEL, 'node_modules'))
if (!deps) console.log('.panel 里没装依赖，跳过 ue/server/panel-modules.d.ts 的核对（在面板目录里跑一次 npm install）')
const problems = deps ? panelModuleProblems(ROOT) : []
if (problems.length)
  errors.push(
    `ue/server/panel-modules.d.ts 有 ${problems.length} 处和面板真实的导出对不上（声明写错了就改声明；面板改了接口就连插件里的用法一起改，` +
      `面板要兼容旧插件的在面板那边改）：\n${problems.join('\n')}`,
  )

if (errors.length) {
  console.error(errors.join('\n'))
  process.exit(1)
}
console.log(`SDK 副本、手写的模块声明和面板一致（插件接口 ${api}）`)
