// 报告分级行的显示规则。用法：node scripts/test.mjs ue web/sections/uekit/gt-rows/tree-view.test.ts
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { TreeRow } from './phases.ts'
import {
  ancestorsOf,
  autoNote,
  childCounts,
  defaultCollapsed,
  durText,
  failedLeaves,
  topDuration,
  visibleRows,
} from './tree-view.ts'

type S = { status: string; title: string; durationMs?: number }
const row = (title: string, depth: number, status = 'succeeded', durationMs?: number): TreeRow<S> => ({
  step: { status, title, durationMs },
  key: title,
  depth,
})
// 0 打开界面 / 1 碰杯（块，失败）/ 2 记录 / 3 等动画（失败）/ 4 走过去（块）/ 5 移动 / 6 检查（失败）
const rows = [
  row('打开界面', 0, 'succeeded', 1200),
  row('碰杯', 0, 'failed', 7100),
  row('记录', 1),
  row('等动画', 1, 'failed', 5000),
  row('走过去', 0, 'succeeded', 2400),
  row('移动', 1),
  row('检查', 0, 'failed', 140),
]
const bad = (s: S) => s.status === 'failed'

describe('tree-view', () => {
  it('子行数和上级', () => {
    assert.deepEqual(childCounts(rows), [0, 2, 0, 0, 1, 0, 0])
    assert.deepEqual(ancestorsOf(rows, 3), [1])
    assert.deepEqual(ancestorsOf(rows, 6), [])
  })
  it('失败的步骤列最具体的那一步，块失败是因为里面失败时不列块', () => {
    assert.deepEqual(failedLeaves(rows, bad), [3, 6])
  })
  it('通过的块默认收起，有失败的块展开', () => {
    assert.deepEqual([...defaultCollapsed(rows, bad)], [4])
    assert.deepEqual(visibleRows(rows, defaultCollapsed(rows, bad)), [0, 1, 2, 3, 4, 6])
  })
  it('只看失败留失败的行和上级块', () => {
    assert.deepEqual(visibleRows(rows, new Set([1]), bad), [1, 3, 6])
  })
  it('顶层用时、用时文字、自动步骤说明', () => {
    assert.equal(topDuration(rows as never), 1200 + 7100 + 2400 + 140)
    assert.equal(durText(0), '')
    assert.equal(durText(9), '')
    assert.equal(durText(140), '140ms')
    assert.equal(durText(5003), '5.0s')
    assert.equal(durText(93000), '1:33')
    assert.equal(autoNote('游戏已在跑，沿用（已完成，用时 0 ms）'), '游戏已在跑，沿用')
  })
})
