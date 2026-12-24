// 插件带的技能检查：
// 1. 每份都写和面板的关联度（面板 ADR 0100、0107）：frontmatter 的 metadata.agent-panel（standalone / enhanced / needs-tools，
//    panel-only 是 needs-tools 的旧写法），面板据此决定能不能单独装、面板外的 Agent 有没有它。
//    正文里用了插件工具（ue_* / blender_* / gptimage_*）的必须是 needs-tools，和面板 shared/skills/portability.ts 的推断同一个口径；
// 2. 写 needs-tools 的入口不超过 8000 字：每次用都整份进上下文，长的拆成同目录的子文件，用到再读；
// 3. 清单里点到的技能都在：skillGuide / skillWhen / 挂载声明 mount（面板 ADR 0113），改名、合并技能时最容易漏
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const LEVELS = ['standalone', 'enhanced', 'needs-tools', 'panel-only']
const NEEDS_TOOLS = new Set(['needs-tools', 'panel-only'])
// 后面跟 .py 的是技能自带的脚本文件名（blender_material.py、ue_preview.py），不是工具
const PLUGIN_TOOL = /\b(?:ue|blender|gptimage)_[a-z][a-z0-9_]*\b(?!\.py\b)/
const ENTRY_MAX = 8000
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
/** 插件目录名 → 它带的技能名 */
const skillsOf = new Map()
for (const file of skillFiles(ROOT)) {
  if (!statSync(file).isFile()) continue
  const text = readFileSync(file, 'utf8')
  const rel = path.relative(ROOT, file)
  const plugin = rel.split(path.sep)[0]
  const dir = path.basename(path.dirname(file))
  skillsOf.set(plugin, (skillsOf.get(plugin) ?? new Set()).add(dir))
  const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1] ?? ''
  const name = /^name:\s*(\S+)/m.exec(fm)?.[1]
  if (name !== dir) errors.push(`${rel}：frontmatter 的 name 是 ${name ?? '空的'}，要和目录名 ${dir} 一样`)
  const level = /^\s+agent-panel:\s*(\S+)/m.exec(fm)?.[1]
  if (!level || !LEVELS.includes(level)) {
    errors.push(
      `${rel}：frontmatter 要写 metadata.agent-panel（standalone / enhanced / needs-tools）和 compatibility，见面板 ADR 0100、0107`,
    )
    continue
  }
  const tool = PLUGIN_TOOL.exec(text.slice(fm.length))?.[0]
  if (tool && !NEEDS_TOOLS.has(level)) errors.push(`${rel}：正文用了插件工具（${tool}），agent-panel 要写 needs-tools`)
  // 旧写法的几份还没整理过，等改成 needs-tools 时一起受这条管
  if (level === 'needs-tools' && [...text].length > ENTRY_MAX)
    errors.push(`${rel}：${[...text].length} 字，入口不超过 ${ENTRY_MAX} 字：不是每次都用得上的挪到同目录的子文件`)
}

for (const e of readdirSync(ROOT, { withFileTypes: true })) {
  const file = path.join(ROOT, e.name, 'plugin.json')
  if (!e.isDirectory() || SKIP.has(e.name) || !existsSync(file)) continue
  const m = JSON.parse(readFileSync(file, 'utf8'))
  const have = skillsOf.get(e.name) ?? new Set()
  const missing = (names, where) => {
    for (const n of names)
      if (!have.has(n)) errors.push(`${e.name}/plugin.json 的 ${where} 点了 ${n}，插件里没有这个技能`)
  }
  missing(Object.keys(m.skillGuide ?? {}), 'skillGuide')
  missing(Object.keys(m.skillWhen ?? {}), 'skillWhen')
  missing(Object.keys(m.mount?.skills ?? {}), 'mount.skills')
  const groups = m.mount?.tools ?? []
  const ids = new Set(groups.map((g) => g.id))
  if (ids.size !== groups.length) errors.push(`${e.name}/plugin.json 的 mount.tools 有重复的 id`)
  for (const [n, v] of [...Object.entries(m.mount?.skills ?? {}), ...groups.map((g) => [g.id, g])])
    for (const r of v.requires ?? [])
      if (!ids.has(r)) errors.push(`${e.name}/plugin.json 的 mount 里 ${n} 要 ${r}，mount.tools 里没有这一组`)
  // 权限行点到的工具组要真的有：写错了这一行在挂载页上永远不出现，用户改不了它
  const perms = m.mount?.perms ?? []
  if (new Set(perms.map((p) => p.id)).size !== perms.length)
    errors.push(`${e.name}/plugin.json 的 mount.perms 有重复的 id`)
  for (const p of perms)
    for (const g of p.groups ?? [])
      if (!ids.has(g))
        errors.push(`${e.name}/plugin.json 的 mount.perms 里 ${p.id} 写了 ${g}，mount.tools 里没有这一组`)
}

if (errors.length) {
  console.error(`技能声明检查没通过：\n  ${errors.join('\n  ')}`)
  process.exit(1)
}
console.log('技能声明检查通过')
