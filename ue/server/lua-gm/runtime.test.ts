// 运行时挂上的 Lua GM：从扫描结果的 call 写法认 GM 表（碰杯复盘 V9）
// 用法：node --test ue/server/lua-gm/runtime.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { gmTables } from './runtime.ts'

const item = (name: string, call?: string) => ({
  name,
  group: '',
  desc: '',
  params: [],
  file: '',
  line: 0,
  ...(call ? { call } : {}),
})

test('从 call 写法和带点的名字认出 GM 表', () => {
  assert.deepEqual(
    gmTables([item('AddItem', '_SP.GMSystem:AddItem({args})'), item('SetLv', '_SP.GMSystem:SetLv({lv})')]),
    [{ table: '_SP.GMSystem', sep: ':' }],
  )
  assert.deepEqual(gmTables([item('GM.Kill')]), [{ table: 'GM', sep: '.' }])
  assert.deepEqual(gmTables([item('Plain')]), [])
})
