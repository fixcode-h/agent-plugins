// 跑着的卡片停住时的行状态。用法：node --test ue/web/gt-tool-card/live-rows.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { callTree, groupPhases } from '../sections/uekit/gt-rows/phases.ts'
import type { GtJob } from '../sections/uekit/gt-run/types.ts'
import { blockFailed, hasRecord } from './live-rows.ts'

type Step = GtJob['steps'][number]
const rec = (o: Partial<Step>) => ({ index: 0, action: 'wait', status: 'succeeded', ...o }) as Step

// 用户 2026-12-01 的现场：预备段 prep 块里 call p_npc，子脚本第一步 p_ready 失败，pauseOnFail 停住
const records = [
  rec({ path: 'setup.0', id: '_pie.setup.0', setup: true }),
  rec({ path: 'setup.1.do.0', id: 'p_map', action: 'call', block: true, setup: true }),
  rec({ path: 'steps.0', id: 'p_ready', calls: ['p_npc'], setup: true, status: 'failed' }),
]
const current = { key: 'p_ready', id: 'p_ready', path: 'steps.0', calls: ['p_npc'], setup: true, step: {} }

test('失败后停住：current 指的那一步已经有记录，不再补「正在跑」（补了会把失败那条盖掉）', () => {
  assert.equal(hasRecord(records, current), true)
  assert.equal(hasRecord(records.slice(0, 2), current), false)
  // 同一路径但在别的子脚本里：不算
  assert.equal(hasRecord(records, { ...current, calls: ['other'] }), false)
})

test('停住时：段是 paused、记着失败几步；还开着的块和调用里有失败就标红', () => {
  const g = groupPhases(records, { live: true, phase: 'setup', paused: true })[0]
  assert.equal(g.state, 'paused')
  assert.equal(g.failed, 1)
  const rows = callTree(records)
  const failedRow = rows.find((r) => r.step?.id === 'p_ready')
  assert.equal(failedRow?.step?.status, 'failed')
  // prep 块（setup.1）和 p_npc 调用都还没收口，是占位行：失败那一步只在 p_npc 下面（调用写的是 id，排在块外面那一层）
  const holders = rows.map((r, i) => (!r.step ? [r.key, blockFailed(rows, i)] : undefined)).filter(Boolean)
  assert.deepEqual(holders, [
    ['setup.1', false],
    ['p_npc', true],
  ])
  // 没停时还是 running
  assert.equal(groupPhases(records, { live: true, phase: 'setup' })[0].state, 'running')
})
