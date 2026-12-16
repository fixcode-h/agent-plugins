// 插件不许自己往各 Agent（CLI）的目录写东西（面板 ADR 0104）：面板的内容只在启动 CLI 时带过去，
// 用户在面板外直接用 Codex / Claude Code 时不能被面板或插件影响。要给 Agent 带技能、MCP 服务、说明，
// 只走面板的通道：插件包里的 skills/（面板原地读、每轮带）、清单里声明的 MCP 服务、SDK 的 installCliMcp
// （用户点了才装到面板外的 CLI，面板记账）、共用的「安装到 Agent」弹窗。
// 这里拦的是源码里写死的 CLI 目录和它们的环境变量；确实只是读、或者是给用户看的说明文字，行尾写 outside-ok 和原因
import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const SKIP = new Set(['node_modules', '.panel', 'dist', '.git', '.tmp', 'sdk', 'scripts', 'wraps', 'locales', 'skills'])
const CLI_DIR =
  /\.claude\/|\.claude\.json|\.codex\/|\.agents\/skills|\.pi\/agent|\.commandcode\b|\bCODEX_HOME\b|\bCLAUDE_CONFIG_DIR\b|\bPI_CODING_AGENT_DIR\b/

function* sources(dir) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.has(e.name)) continue
    const p = path.join(dir, e.name)
    if (e.isDirectory()) yield* sources(p)
    else if (/\.(ts|tsx|mjs)$/.test(e.name) && !/\.test\.(ts|tsx|mjs)$/.test(e.name)) yield p
  }
}

const errors = []
for (const file of sources(ROOT)) {
  const lines = readFileSync(file, 'utf8').split('\n')
  lines.forEach((line, i) => {
    // 注释里讲原因的不算：只看代码
    const code = line.replace(/\/\/.*$/, '').replace(/^\s*\*.*$/, '')
    if (CLI_DIR.test(code) && !line.includes('outside-ok'))
      errors.push(`${path.relative(ROOT, file)}:${i + 1}：${CLI_DIR.exec(code)[0]}`)
  })
}
if (errors.length) {
  console.error(
    `插件源码里出现了 Agent（CLI）自己的目录（面板 ADR 0104：插件不自己往那里读写，走面板的通道；确实需要的行尾写 outside-ok 和原因）：\n  ${errors.join('\n  ')}`,
  )
  process.exit(1)
}
