import { test } from 'node:test'
import assert from 'node:assert/strict'
import { selfTestPrompt, selfTestText } from './selftest-text.ts'

const batch = {
  id: 'b1',
  active: false,
  total: 2,
  passed: 1,
  failed: 1,
  items: [
    { scenario: '@selftest/01.json', name: '点击输入和弹窗', status: 'passed' },
    { scenario: '@selftest/04.json', name: '乱点-发现报错', status: 'failed', failedStep: 3, message: '没发现问题' },
  ],
}

test('自测结果文字：总数、每个场景一行，失败写第几步和原因', () => {
  const s = selfTestText(batch, '2.13.0')
  assert.match(s, /2 个场景，通过 1，失败 1/)
  assert.match(s, /✓ 点击输入和弹窗/)
  assert.match(s, /✗ 乱点-发现报错 第 3 步：没发现问题/)
})

test('让 Agent 看：带上结果原文', () => {
  assert.match(selfTestPrompt(batch), /乱点-发现报错/)
})

test('人停的（GameTest 2.21.0 cancelled 算在 aborted 里）和游戏没了的分开写个数', () => {
  const s = selfTestText({
    ...batch,
    total: 3,
    aborted: 2,
    cancelled: 1,
    items: [
      { scenario: '@selftest/02.json', name: '弹窗', status: 'aborted', cancelled: true, message: '测试被人为停止' },
    ],
  })
  assert.match(s, /游戏被停止 1，已停止 1/)
  assert.match(s, /- 弹窗/)
  // 旧版没有 cancelled：照旧全算游戏被停止
  assert.match(selfTestText({ ...batch, aborted: 2 }), /游戏被停止 2$/m)
})
