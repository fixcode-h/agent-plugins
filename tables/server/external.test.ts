/**
 * 表格动作对面板外开放：清单、声明、说明三处要对得上。对不上时不报错，只是挂载页勾了也没有这个工具、
 * 权限改了不起作用，或者说明里叫 Agent 去调一个外面没有的工具
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { z } from 'zod'
import { tableActions } from './actions.ts'
import { EDIT, editAsk } from './external.ts'

const manifest = JSON.parse(readFileSync(new URL('../plugin.json', import.meta.url), 'utf8'))
const outside = tableActions.filter((a) => a.external)
const names = outside.map((a) => a.name)

test('清单里写的就是开放的那几个，权限行都登记过', () => {
  assert.deepEqual([...manifest.mount.tools[0].tools].sort(), [...names].sort())
  const rows = manifest.mount.perms.map((p: { id: string }) => p.id)
  for (const a of outside)
    for (const args of [{}, { force: true }]) {
      const p = a.external!.perm
      for (const id of [typeof p === 'function' ? p(args) : p].flat()) assert.ok(rows.includes(id), `${a.name}：${id}`)
    }
})

test('对外的说明不提外面没有的动作（例如 table.propose 要在表格页上点）', () => {
  for (const a of outside) {
    const guide = a.external!.guide ?? { useWhen: a.useWhen, avoidWhen: a.avoidWhen }
    const text = JSON.stringify([
      a.external!.description ?? a.description,
      guide,
      z.toJSONSchema(a.input, { io: 'input' }),
    ])
    for (const [name] of text.matchAll(/table\.[a-z_]+/g))
      assert.ok(names.includes(name), `${a.name} 的说明里有 ${name}`)
  }
})

test('跳过结构检查单独问；弹窗那句话碰到写错的参数也不抛错', () => {
  const perm = EDIT.perm as (a: Record<string, unknown>) => string | readonly string[]
  assert.deepEqual([perm({ set: [] })].flat(), ['write'])
  assert.ok([perm({ force: true })].flat().includes('force'))
  assert.match(
    editAsk({ path: 'Config/Item.csv', set: [{}, {}], removeColumns: ['Q'], force: true }),
    /Item\.csv.*改 2 行、改 1 列、跳过结构检查/,
  )
  assert.doesNotThrow(() => editAsk({ path: 3, set: 'x', add: null }))
})
