// 父对话不跑 GameTest（gt-parent.ts）：哪些对话算父对话、拦哪些调用
// 用法：node --test ue/server/uekit/gt-parent.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isParentRun, isParentTask, noteRunKind, parentDenied } from './gt-parent.ts'

test('只有项目里的顶层对话算父对话；子对话、Bug、工作流、AI 分析都能跑', () => {
  assert.equal(isParentRun({ kind: 'parent' }), true)
  assert.equal(isParentRun({ kind: 'child', parentTaskId: 'p' }), false)
  assert.equal(isParentRun({ kind: 'bug', parentTaskId: 'p' }), false)
  assert.equal(isParentRun({ kind: 'bug' }), false)
  assert.equal(isParentRun({ kind: 'analysis' }), false)
  assert.equal(isParentRun({ kind: 'flow-run', parentTaskId: 'p' }), false)
  assert.equal(isParentRun({ kind: 'workflow' }), false)
  // 旧面板没有 kind
  assert.equal(isParentRun({ mode: 'agent' }), true)
  assert.equal(isParentRun({ parentTaskId: 'p', mode: 'agent' }), false)
  assert.equal(isParentRun({ mode: 'workflow' }), false)
})

test('只拦跑测试，写脚本、校验、查找不拦', () => {
  assert.equal(parentDenied('ue_gametest', { action: 'run', scenario: 'a.json' }), true)
  assert.equal(parentDenied('ue_gametest', { action: 'step' }), true)
  for (const action of ['look', 'validate', 'edit', 'report', 'job'])
    assert.equal(parentDenied('ue_gametest', { action }), false, action)
  assert.equal(parentDenied('ue_gm', { action: 'run' }), false)
})

test('钩子按挂工具时记下的 kind 判断，没记过的看有没有父对话', () => {
  noteRunKind({ taskId: 'bug1', kind: 'bug' })
  assert.equal(isParentTask({ id: 'bug1', parent: true }), false)
  noteRunKind({ taskId: 'p1', kind: 'parent' })
  assert.equal(isParentTask({ id: 'p1', parent: true }), true)
  assert.equal(isParentTask({ id: 'unknown', parent: true }), true)
  assert.equal(isParentTask({ id: 'unknown2', parent: false }), false)
})
