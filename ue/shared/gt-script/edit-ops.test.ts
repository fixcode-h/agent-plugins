import assert from 'node:assert/strict'
import { test } from 'node:test'
import { applyEditOps } from './edit-ops.ts'
import type { GtScript } from './types.ts'

const doc = (): GtScript => ({
  kind: 'gametest-scenario',
  schemaVersion: 5,
  setup: [{ action: 'wait', id: 'w1', params: { until: 'seconds', seconds: 1 } }],
  steps: [
    { action: 'ui.click', id: 's1', params: { target: 'a' } },
    { action: 'if', id: 'if1', cond: { expr: 'true' }, then: [{ action: 'mark', id: 's2' }] },
    { action: 'assert', id: 's3', params: { cond: { expr: '1 == 1' } } },
  ],
})

const ids = (d: GtScript, k: 'setup' | 'steps') => (d[k] ?? []).map((s) => s.id)

test('edit：按 id 插入、改参数、删除，Agent 给的 id 不撞就留着', () => {
  const r = applyEditOps(doc(), [
    { op: 'insert', after: 's1', step: { action: 'mark', id: 'chk' } },
    { op: 'set', id: 's1', params: { target: 'b', extra: 1 } },
    { op: 'set', id: 's1', params: { extra: null }, fields: { title: '点按钮' } },
    { op: 'remove', id: 's3' },
  ])
  assert.ok(!('error' in r))
  assert.deepEqual(ids(r.doc, 'steps'), ['s1', 'chk', 'if1'])
  assert.deepEqual(r.doc.steps?.[0], { action: 'ui.click', id: 's1', params: { target: 'b' }, title: '点按钮' })
  assert.deepEqual(r.changed[0], ['chk'])
})

test('edit：撞了的 id 重新发；插到段末；块里的步骤也能按 id 找到', () => {
  const r = applyEditOps(doc(), [
    { op: 'insert', section: 'setup', step: { action: 'mark', id: 's1' } },
    { op: 'replace', id: 's2', step: { action: 'wait', params: { until: 'seconds', seconds: 2 } } },
  ])
  assert.ok(!('error' in r))
  assert.equal(r.doc.setup?.length, 2)
  assert.notEqual(r.doc.setup?.[1].id, 's1')
  assert.equal((r.doc.steps?.[1].then as { id: string; action: string }[])[0].action, 'wait')
  assert.equal((r.doc.steps?.[1].then as { id: string }[])[0].id, 's2')
})

test('edit：move 到别的步骤后面；有一条做不了就整个不改', () => {
  const r = applyEditOps(doc(), [{ op: 'move', id: 's1', after: 's3' }])
  assert.ok(!('error' in r))
  assert.deepEqual(ids(r.doc, 'steps'), ['if1', 's3', 's1'])
  const bad = applyEditOps(doc(), [
    { op: 'remove', id: 's1' },
    { op: 'set', id: 'nope', params: {} },
  ])
  assert.ok('error' in bad && /第 2 条/.test(bad.error))
  assert.ok('error' in applyEditOps(doc(), []))
})

test('edit：doc 改顶层字段，null 删掉；三段不经 doc 改', () => {
  const r = applyEditOps(doc(), [{ op: 'doc', fields: { vars: { n: 1 }, name: null } }])
  assert.ok(!('error' in r))
  assert.deepEqual((r.doc as Record<string, unknown>).vars, { n: 1 })
  assert.equal('name' in r.doc, false)
  const bad = applyEditOps(doc(), [{ op: 'doc', fields: { steps: [] } }])
  assert.ok('error' in bad && /insert/.test(bad.error))
})
