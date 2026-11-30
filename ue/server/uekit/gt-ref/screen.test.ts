// ue_gametest look what=screen（screen.ts）。用法：node --test ue/server/uekit/gt-ref/screen.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { gtScreen, screenLine } from './screen.ts'

test('条目、容器、文字压成一行，纯布局面板不占行', () => {
  assert.equal(
    screenLine({
      id: 'n3',
      depth: 1,
      class: 'ListView',
      part: 'ListItems',
      container: { kind: 'list', count: 12, entryClass: 'WBP_BagEntry_C' },
    }),
    '  ListView part=ListItems [list 12 项 WBP_BagEntry] (n3)',
  )
  assert.equal(
    screenLine({ id: 'n4', depth: 2, class: 'WBP_BagEntry_C', user: true, entry: { container: 'n3', index: 0 } }),
    '    条目#0 WBP_BagEntry (n4)',
  )
  assert.equal(
    screenLine({ id: 'n5', depth: 3, class: 'TextBlock', part: 'TxtName', text: '铁剑' }),
    '      TextBlock part=TxtName "铁剑" (n5)',
  )
  assert.equal(screenLine({ id: 'n6', depth: 3, class: 'CanvasPanel', part: 'Root' }), undefined)
})

test('不带 node 调 gt.tree 只列看得见的并分页，带 node 调 gt.refFor', async () => {
  const calls: [string, unknown][] = []
  const op = async (name: string, args?: Record<string, unknown>) => {
    calls.push([name, args])
    if (name === 'gt.tree')
      return { nodes: Array.from({ length: 5 }, (_, i) => ({ id: `n${i}`, depth: 0, class: 'Button', part: `B${i}` })) }
    return { ref: { class: 'WBP_BagEntry' }, matches: 1 }
  }
  const list = await gtScreen(op, { limit: 2, offset: 1 })
  assert.deepEqual(calls[0], ['gt.tree', { onlyVisible: true, limit: 1500 }])
  assert.equal(list.count, 2)
  assert.equal(list.total, 5)
  assert.equal(list.nextOffset, 3)
  assert.deepEqual(list.lines, ['Button part=B1 (n1)', 'Button part=B2 (n2)'])
  const ref = await gtScreen(op, { node: 'n4' })
  assert.deepEqual(calls[1], ['gt.refFor', { node: 'n4' }])
  assert.deepEqual(ref.ref, { class: 'WBP_BagEntry' })
})
