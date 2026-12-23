// 场景详情页的步骤行。用法：node scripts/test.mjs ue web/sections/uekit/gt-rows/rows.test.ts
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { numOf, resultKey, runStart } from './rows.ts'

describe('resultKey', () => {
  it('有 path 按路径，没有按顶层序号', () => {
    assert.equal(resultKey({ index: 0, path: 'steps.1.do.0' }), 'steps.1.do.0')
    assert.equal(resultKey({ index: 2 }), 'steps.2')
    assert.equal(resultKey({ index: 0, setup: true }), undefined)
  })
  it('从顶层第 n 步起的临时运行加上 n；只跑一步的换成那一步的路径', () => {
    assert.equal(resultKey({ index: 0, path: 'steps.0.do.1' }, 1), 'steps.1.do.1')
    assert.equal(resultKey({ index: 1 }, 2), 'steps.3')
    assert.equal(resultKey({ index: 0, path: 'steps.0' }, 'steps.1.do.0'), 'steps.1.do.0')
  })
})

describe('runStart', () => {
  it('顶层给序号，块里给路径', () => {
    assert.deepEqual(runStart('steps.2'), { index: 2 })
    assert.deepEqual(runStart('steps.1.do.0'), { from: 'steps.1.do.0' })
  })
})

describe('numOf', () => {
  it('同一槽里别的步骤的序号', () => {
    assert.equal(numOf({ i: 3, no: '4' })(0), '1')
    assert.equal(numOf({ i: 0, no: '2.2.2' })(1), '2.2.3')
  })
})
