// 插件带的技能都要写和面板的关联度（面板 ADR 0100）：frontmatter 的 metadata.agent-panel（standalone / enhanced / panel-only），
// 面板据此决定「安装到 Agent」时提示什么、装出去的副本要不要加「不在面板里时」的说明。
// 正文里用了插件工具（ue_* / blender_* / gptimage_*）的必须是 panel-only，和面板 shared/skills/portability.ts 的推断同一个口径
import { readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const LEVELS = ['standalone', 'enhanced', 'panel-only']
const PLUGIN_TOOL = /\b(?:ue|blender|gptimage)_[a-z][a-z0-9_]*\b/
const SKIP = new Set(['node_modules', '.panel', 'dist', '.git', '.tmp'])

function* skillFiles(dir) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.has(e.name)) continue
    const p = path.join(dir, e.name)
    if (e.isDirectory()) yield* skillFiles(p)
    else if (e.name === 'SKILL.md' && p.includes(`${path.sep}skills${path.sep}`)) yield p
  }
}

const errors = []
for (const file of skillFiles(ROOT)) {
  if (!statSync(file).isFile()) continue
  const text = readFileSync(file, 'utf8')
  const rel = path.relative(ROOT, file)
  const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1] ?? ''
  const level = /^\s+agent-panel:\s*(\S+)/m.exec(fm)?.[1]
  if (!level || !LEVELS.includes(level)) {
    errors.push(`${rel}：frontmatter 要写 metadata.agent-panel（${LEVELS.join(' / ')}）和 compatibility，见面板 ADR 0100`)
    continue
  }
  const body = text.slice(fm.length)
  if (PLUGIN_TOOL.test(body) && level !== 'panel-only')
    errors.push(`${rel}：正文用了插件工具（${PLUGIN_TOOL.exec(body)[0]}），agent-panel 要写 panel-only`)
}
if (errors.length) {
  console.error(`技能声明检查没通过：\n  ${errors.join('\n  ')}`)
  process.exit(1)
}
console.log('技能声明检查通过')
