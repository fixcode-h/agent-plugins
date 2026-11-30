import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { GtScript } from '../../../../../shared/gt-script/index.ts'
import { scopeOfStep, stepPath, visibleAt } from './follow.ts'

const doc = (): GtScript => ({
  schemaVersion: 3,
  steps: [
    { id: 's1', action: 'click', target: 'X:Y' },
    {
      id: 'g1',
      action: 'group',
      do: [
        { id: 'a1', action: 'wait', seconds: 1 },
        { id: 'if1', action: 'if', cond: { all: [] }, then: [{ id: 'a2', action: 'wait', seconds: 1 }], else: [] },
      ],
    },
  ],
})

test('跑到子图里面：最外层画布上停在子图节点，跟随时进到子图那一层', () => {
  const d = doc()
  const outer = new Set(['#start', 's1', 'g1'])
  assert.deepEqual(stepPath(d, 'a2'), ['steps', 1, 'do', 1, 'then', 0])
  assert.equal(
    visibleAt(d, 'a2', (k) => outer.has(k)),
    'g1',
  )
  assert.equal(
    visibleAt(d, 's1', (k) => outer.has(k)),
    's1',
  )
  // 如果不算一层：子图里面那一层画布上直接看得到 a2
  const inner = new Set(['a1', 'if1', 'a2'])
  assert.equal(
    visibleAt(d, 'a2', (k) => inner.has(k)),
    'a2',
  )
  assert.equal(scopeOfStep(d, 'a2'), 'g1')
  assert.equal(scopeOfStep(d, 's1'), '')
  assert.equal(scopeOfStep(d, 'nope'), undefined)
  assert.equal(
    visibleAt(d, 'nope', (k) => outer.has(k)),
    undefined,
  )
})
