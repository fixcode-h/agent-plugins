import assert from 'node:assert/strict'
import { test } from 'node:test'
import { pieOf } from './pie.ts'

test('pie：没写时按内容判断，和 GameTest 的 Resolve 一致', () => {
  assert.equal(pieOf({ steps: [{ action: 'ui.click' }] }).mode, 'auto')
  assert.equal(pieOf({ setup: [{ action: 'pie.start' }], steps: [{ action: 'ui.click' }] }).mode, 'manual')
  // 块里的 level.load 也算
  assert.equal(pieOf({ steps: [{ action: 'if', then: [{ action: 'level.load' }] }] }).mode, 'manual')
  assert.equal(pieOf({ steps: [{ action: 'editor.ensure' }, { action: 'mark' }] }).mode, 'none')
  // 停用的 pie.start 不算
  assert.equal(pieOf({ steps: [{ action: 'pie.start', enabled: false }, { action: 'ui.click' }] }).mode, 'auto')
})

test('pie：脚本写了就按写的', () => {
  assert.deepEqual(pieOf({ pie: 'none', steps: [{ action: 'ui.click' }] }), { mode: 'none', explicit: true })
  assert.deepEqual(pieOf({ pie: { mode: 'auto', map: '/Game/A' }, setup: [{ action: 'pie.start' }] }), {
    mode: 'auto',
    explicit: true,
    map: '/Game/A',
  })
  assert.equal(pieOf({ pie: { fresh: 'always' }, steps: [{ action: 'ui.click' }] }).fresh, 'always')
})
