import assert from 'node:assert/strict'
import { test } from 'node:test'
import { reloadOutcome } from './result.ts'

test('重载结果：成功、失败、没变化的模块分开；2.28 的用时和没走完读得出来，旧版没有这些字段', () => {
  const r = reloadOutcome({
    items: [
      { module: 'A', ok: true, changed: 2, tables: 3 },
      { module: 'B', ok: true, changed: 0 },
      { module: 'C', ok: false, error: '语法错' },
    ],
    ms: 42,
    walk: { nodes: 1_000_000, ms: 30, truncated: true },
  })
  assert.deepEqual([r.done, r.failed.map((x) => x.module), r.same], [['A', 'B'], ['C'], ['B']])
  assert.equal(r.truncated, true)
  assert.equal(r.ms, 42)
  // 项目自己的热重载（没有 changed）、2.27 的回包（没有 walk / ms）
  const old = reloadOutcome({ items: [{ module: 'A', ok: true }] })
  assert.deepEqual([old.same, old.truncated, old.ms], [[], false, undefined])
})
