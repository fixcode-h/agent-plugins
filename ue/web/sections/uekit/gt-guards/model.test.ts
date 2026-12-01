import assert from 'node:assert/strict'
import { test } from 'node:test'
import { blankGuard, blockersToGuards, removeGuard, tidyGuards } from './model.ts'

test('阻挡界面按协议 5.1 改写成守护', () => {
  const g = blockersToGuards([
    { widget: 'WBP_Notice', action: 'close', delayMs: 300 },
    { widget: 'WBP_Guide', action: 'call', function: 'OnSkip', note: '引导', enabled: false },
    { widget: 'WBP_Event', action: 'command', command: 'gm.SkipEvent' },
    { widget: '  ', action: 'close' },
  ])
  assert.equal(g.length, 3)
  assert.deepEqual(g[0], {
    id: 'b1',
    name: 'WBP_Notice',
    when: { target: 'WBP_Notice:.', onScreen: true, settleMs: 300 },
    do: [{ action: 'widget.close', target: 'WBP_Notice:.' }],
  })
  assert.deepEqual(g[1].do, [{ action: 'widget.call', target: 'WBP_Guide:.', function: 'OnSkip' }])
  assert.equal(g[1].name, '引导')
  assert.equal(g[1].disabled, true)
  assert.deepEqual(g[2].do, [{ action: 'console', command: 'gm.SkipEvent' }])
})

test('存盘前去掉默认值和空条', () => {
  const out = tidyGuards([
    { id: 'g1', when: { target: 'A:.' }, do: [], max: 20, after: 'retry', cooldownMs: 500, name: '' },
    { id: 'g2' },
  ])
  assert.deepEqual(out, [{ id: 'g1', when: { target: 'A:.' }, do: [], cooldownMs: 500 }])
})

test('新守护的 id 不和已有的撞', () => {
  assert.equal(blankGuard(new Set(['g1', 'g2'])).id, 'g3')
})

test('removeGuard 删掉第 i 条守护，删空了不留 guards 字段', () => {
  const a = { id: 'g1', when: { target: 'A', onScreen: true }, do: [] }
  const b = { id: 'g2', when: { target: 'B', onScreen: true }, do: [] }
  const doc = { name: 't', guards: [a, b] }
  assert.deepEqual(removeGuard(doc, 0).guards, [b])
  assert.equal('guards' in removeGuard({ name: 't', guards: [a] }, 0), false)
})

test('事件守护（on）按自己的默认值收：max 0、cooldownMs 0 不写，写了 20 次、1000 毫秒照留', () => {
  const on = { event: 'clink', name: 'phase' }
  const out = tidyGuards([
    { id: 'g1', on, do: [], max: 0, cooldownMs: 0, unlessStepTargets: false },
    { id: 'g2', on, do: [], max: 20, cooldownMs: 1000 },
  ])
  assert.deepEqual(out, [
    { id: 'g1', on, do: [] },
    { id: 'g2', on, do: [], max: 20, cooldownMs: 1000 },
  ])
})
