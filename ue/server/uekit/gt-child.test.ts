// 子任务不跑 GameTest（gt-child.ts）：哪些对话算子任务、拦哪些调用
// 用法：node --test ue/server/uekit/gt-child.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { childDenied, isChildRun } from './gt-child.ts'

test('子对话、父对话下的 Bug 算子任务；顶层对话、工作流不算', () => {
  assert.equal(isChildRun({ kind: 'child', parentTaskId: 'p' }), true)
  assert.equal(isChildRun({ kind: 'bug', parentTaskId: 'p' }), true)
  assert.equal(isChildRun({ kind: 'parent' }), false)
  assert.equal(isChildRun({ kind: 'flow-run', parentTaskId: 'p' }), false)
  assert.equal(isChildRun({ kind: 'workflow', parentTaskId: 'p' }), false)
  // 旧面板没有 kind
  assert.equal(isChildRun({ parentTaskId: 'p', mode: 'agent' }), true)
  assert.equal(isChildRun({ parentTaskId: 'p', mode: 'workflow' }), false)
})

test('只拦跑测试，写脚本、校验、查找不拦', () => {
  assert.equal(childDenied('ue_gametest', { action: 'run', scenario: 'a.json' }), true)
  assert.equal(childDenied('ue_gametest', { action: 'step' }), true)
  for (const action of ['look', 'validate', 'edit', 'report', 'job'])
    assert.equal(childDenied('ue_gametest', { action }), false, action)
  assert.equal(childDenied('ue_gm', { action: 'run' }), false)
})
