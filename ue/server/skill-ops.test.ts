// 技能里教的蓝图操作名要和工具认的一致：以前写着 setProperty，照着做必报错。
// 用法（在仓库根）：node scripts/test.mjs ue server/skill-ops.test.ts
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'

const read = (rel: string) => readFile(new URL(rel, import.meta.url), 'utf8')

test('技能示例和正文里的操作名，都在 ue_blueprint 的操作说明里', async () => {
  const help = (await read('./tools-asset.ts')).split('const EDIT_HELP = `')[1].split('`')[0]
  const known = new Set(help.match(/[a-z]+(?:_[a-z]+)+|connect|disconnect|move|comment|reparent/g))
  const skill = await read('../skills/engineering/ue-asset-authoring/SKILL.md')
  const used = [...skill.matchAll(/"op": "([^"]+)"/g)].map((m) => m[1])
  assert.ok(used.length > 3)
  for (const op of used) assert.ok(known.has(op), `工具不认识 ${op}`)
  assert.ok(!/setProperty/.test(skill))
  for (const op of ['set_component', 'set_default']) assert.ok(known.has(op) && skill.includes(op), op)
})
