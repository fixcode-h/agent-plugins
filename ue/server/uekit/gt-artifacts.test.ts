import assert from 'node:assert/strict'
import { test } from 'node:test'
import { artifactKind } from './gt-artifact-kind.ts'
import { gtVerdict, withBlockedHint } from './gt-verdict.ts'
import { waitIdle } from './gt-job-wait.ts'

test('产物种类：Lua 页绑的编译工具、名字像导表的', () => {
  const lua = { fullTool: 'build-lua', incrementalTool: 'build-lua-inc' }
  assert.equal(artifactKind({ id: 'build-lua-inc' }, lua), 'lua')
  assert.equal(artifactKind({ id: 'x', name: '导表（全部）' }, lua), 'tables')
  assert.equal(artifactKind({ id: 'export-excel' }, {}), 'tables')
  assert.equal(artifactKind({ id: 'open-folder', name: '打开目录' }, lua), undefined)
})

test('游戏被停（aborted）：不算通过也不算失败，提示直接重跑', () => {
  const r = { scenario: 'a.json', succeeded: false, outcome: 'aborted', abortedReason: 'PIE 被停止' }
  assert.equal(gtVerdict(r), undefined)
  assert.match(String(withBlockedHint(r).next), /直接重跑/)
})

test('人停的（GameTest 2.21.0 cancelled）：没有结论，提示先问用户，不催重跑', () => {
  const r = {
    scenario: 'a.json',
    succeeded: false,
    outcome: 'aborted',
    cancelled: true,
    abortedReason: '测试被人为停止，没跑完：停在「等结算界面」',
  }
  assert.equal(gtVerdict(r), undefined)
  const next = String(withBlockedHint(r).next)
  assert.match(next, /等结算界面/)
  assert.match(next, /先问用户/)
  assert.doesNotMatch(next, /直接重跑/)
})

test('waitIdle：等到不忙；等不到返回最后一次', async () => {
  let n = 0
  let t = 0
  const o = { waitMs: 1000, sleep: async (ms: number) => void (t += ms), now: () => t }
  const done = await waitIdle(async () => ({ busy: ++n < 3 }), o)
  assert.equal(done.busy, false)
  t = 0
  const stuck = await waitIdle(async () => ({ busy: true }), o)
  assert.equal(stuck.busy, true)
})
