import assert from 'node:assert/strict'
import { test } from 'node:test'
import { applyEditOps } from '../gt-script/edit-ops.ts'
import type { GtScript } from '../gt-script/types.ts'
import { compareLast } from './compare-last.ts'
import { editsFor, fixForAgent, fixOf, flakyOf } from './fix.ts'

const ref = { class: 'WBP_Bag_C', ident: [{ prop: '@:text', op: 'eq', value: '使用' }] }

test('找不到对象：候选转成改 target 的 edits，target 换成 {obj: ref}', () => {
  const f = fixOf([
    { id: 's1', status: 'passed' },
    {
      id: 's2',
      status: 'failed',
      payload: {
        triage: {
          category: 'locate',
          why: '没找到',
          next: '换引用',
          field: 'target',
          candidates: [{ name: 'Btn_Use', class: 'Button', diff: ['文字不同'], ref, matches: 1 }],
        },
      },
    },
  ])
  assert.equal(f?.at, 's2')
  assert.equal(f?.category, 'locate')
  assert.deepEqual(f?.options[0].edits, [{ op: 'set', id: 's2', fields: { target: { obj: ref } } }])
  // 和 action=edit 是同一份改法：能直接套到脚本上
  const doc: GtScript = {
    kind: 'gametest-scenario',
    schemaVersion: 5,
    steps: [{ action: 'click', id: 's2', target: { obj: { class: 'X' }, part: 'Btn' } }],
  }
  const r = applyEditOps(doc, f!.options[0].edits)
  assert.ok(!('error' in r))
  if (!('error' in r)) assert.deepEqual(r.doc.steps?.[0].target, { obj: ref })
  const forAgent = fixForAgent(f)
  assert.equal(forAgent?.candidates?.[0].diff, '文字不同')
})

test('obj 参数直接换成 ref；被现场重试取代的失败、警告不算', () => {
  assert.deepEqual(editsFor('a', 'obj', { ref }), [{ op: 'set', id: 'a', fields: { obj: ref } }])
  assert.deepEqual(editsFor('', 'obj', { ref }), [])
  assert.equal(
    fixOf([
      { id: 'a', status: 'failed', superseded: true, payload: { triage: { category: 'locate' } } },
      { id: 'b', status: 'failed', warn: true, payload: { triage: { category: 'value' } } },
    ]),
    undefined,
  )
})

test('时好时坏：最近 10 次既有通过又有失败', () => {
  assert.deepEqual(flakyOf('pfpp'), { runs: 4, failed: 1 })
  assert.deepEqual(flakyOf('k'), { runs: 1, failed: 1 })
  assert.equal(flakyOf('pppp'), undefined)
  assert.equal(flakyOf('ffb'), undefined)
  // 只看最近 10 次
  assert.equal(flakyOf('ppppppppppf'), undefined)
})

test('和上次通过对比：第一个不一样的步骤、变慢的步骤', () => {
  const last = [
    { id: 'a', status: 'passed', durationMs: 100 },
    { id: 'b', status: 'passed', durationMs: 500 },
    { id: 'c', status: 'passed', durationMs: 200 },
  ]
  const now = [
    { id: 'a', status: 'passed', durationMs: 3000 },
    { id: 'b', status: 'failed', durationMs: 5000, message: '超时' },
    { id: 'c', status: 'skipped' },
  ]
  const r = compareLast(now, last)
  assert.equal(r.firstDiff?.key, 'b')
  assert.equal(r.firstDiff?.change, 'failed')
  assert.deepEqual(
    r.rows.map((x) => [x.key, x.change]),
    [
      ['a', 'slower'],
      ['b', 'failed'],
    ],
  )
  assert.equal(r.shared, 3)
  // 这次多了一步、少了一步（没失败时才列少的）
  const r2 = compareLast(
    [
      { id: 'a', status: 'passed' },
      { id: 'n', status: 'passed' },
    ],
    last,
  )
  assert.deepEqual(
    r2.rows.map((x) => [x.key, x.change]),
    [
      ['n', 'new'],
      ['b', 'missing'],
      ['c', 'missing'],
    ],
  )
})
