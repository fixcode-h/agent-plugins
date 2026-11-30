import { test } from 'node:test'
import assert from 'node:assert/strict'
import { lastRunMarks, msText } from './last-run.ts'

test('上次运行：每步结果、用时、段小结', () => {
  const m = lastRunMarks([
    { index: 0, path: 'setup.0', setup: true, id: 'a', status: 'succeeded', durationMs: 40 },
    { index: 0, path: '0', id: 'b', status: 'succeeded', durationMs: 1200 },
    { index: 1, path: '1', id: 'c', status: 'failed', durationMs: 300 },
    // 循环第二轮通过了，仍按失败标；用时取最后一轮
    { index: 1, path: '1', id: 'c', status: 'succeeded', durationMs: 250 },
    // 子脚本里的步骤不标到本脚本
    { index: 0, path: '2', id: 'b', status: 'failed', calls: ['2'] },
  ])
  assert.deepEqual(m.status, { a: 'ok', b: 'ok', c: 'fail' })
  assert.deepEqual(m.ms, { a: 40, b: 1200, c: 250 })
  assert.deepEqual(m.phases.setup, { total: 1, passed: 1, failed: 0 })
  assert.equal(m.phases.teardown, undefined)
})

test('用时文字', () => {
  assert.equal(msText(320), '320ms')
  assert.equal(msText(1530), '1.5s')
})
