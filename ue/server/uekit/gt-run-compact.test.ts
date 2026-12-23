// job / report 收紧：结论和失败在前、循环轮次折叠、通过的步骤不带 payload；预备等待没等到的提示（碰杯复盘 V10–V12）
// 用法：node --test ue/server/uekit/gt-run-compact.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compactRun } from './gt-run-compact.ts'
import { withBlockedHint } from './gt-verdict.ts'

test('失败步骤提到最前面，循环通过的轮次折成一行', () => {
  const steps = [
    ...Array.from({ length: 180 }, (_, i) => ({
      id: 'read',
      action: 'lua',
      status: 'succeeded',
      iter: i,
      message: 'ok',
      payload: { big: 1 },
    })),
    { id: 'p_obj', action: 'loop', status: 'failed', message: '循环跑满 180 轮', payload: { why: 1 } },
  ]
  const r = compactRun({ steps, runId: 'r1', succeeded: false, outcome: 'failed', scenario: 'a.json', extra: 1 })
  const keys = Object.keys(r)
  assert.deepEqual(keys.slice(0, 5), ['succeeded', 'outcome', 'scenario', 'runId', 'failures'])
  assert.equal(keys.at(-1), 'steps')
  const s = r.steps as Record<string, unknown>[]
  assert.equal(s.length, 2)
  assert.equal(s[0].iter, '0–179')
  assert.equal(s[0].count, 180)
  assert.equal(s[0].payload, undefined)
  assert.deepEqual((r.failures as Record<string, unknown>[])[0].payload, { why: 1 })
})

test('预备等待跑满时提示先查等待写法，别的原因还是补前置', () => {
  const wait = withBlockedHint({ outcome: 'blocked', blockedStep: 'p_obj', blockedReason: '循环跑满 180 轮' })
  assert.match(String(wait.next), /gapMs/)
  const pre = withBlockedHint({ outcome: 'blocked', blockedStep: 'p_cfg', blockedReason: '表里没有这一行' })
  assert.match(String(pre.next), /先补前置/)
})

test('停止标记和「报告没存下来」排在前面，长报告截短时也留得住', () => {
  const r = compactRun({ steps: [], environment: [1], reportError: '磁盘满了', cancelled: true, outcome: 'aborted' })
  assert.deepEqual(Object.keys(r).slice(0, 3), ['outcome', 'cancelled', 'reportError'])
})

test('重做通过的：被取代的失败不进 failures，重做次数排在前面（GameTest 2.21.0）', () => {
  const steps = [
    { id: 'slow', action: 'click', status: 'failed', superseded: true, message: '没找到；重做第 1 次（共 2 次）' },
    { id: 'slow', action: 'click', status: 'succeeded', retried: 1, message: 'ok' },
  ]
  const r = compactRun({ steps, total: 2, retried: 1, succeeded: true, outcome: 'passed' })
  assert.equal(r.failures, undefined)
  assert.deepEqual(Object.keys(r).slice(0, 3), ['succeeded', 'outcome', 'retried'])
  assert.equal((r.steps as Record<string, unknown>[])[1].retried, 1)
})
