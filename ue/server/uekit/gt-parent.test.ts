// 父对话不跑 GameTest（gt-parent.ts）：哪些对话算父对话、拦哪些调用
// 用法：node --test ue/server/uekit/gt-parent.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { SOLO_NOTE, isParentRun, isParentTask, noteRunKind, parentDenied, soloNote } from './gt-parent.ts'

test('只有项目里的顶层对话算父对话；子对话、Bug、工作流、AI 分析都能跑', () => {
  assert.equal(isParentRun({ kind: 'parent' }), true)
  assert.equal(isParentRun({ kind: 'child' }), false)
  assert.equal(isParentRun({ kind: 'bug' }), false)
  assert.equal(isParentRun({ kind: 'bug' }), false)
  assert.equal(isParentRun({ kind: 'analysis' }), false)
  assert.equal(isParentRun({ kind: 'flow-run' }), false)
  assert.equal(isParentRun({ kind: 'workflow' }), false)
})

test('全能对话自己动手，不算要把测试交出去的父对话；协调器、分不出模式的旧面板照旧算', () => {
  assert.equal(isParentRun({ kind: 'parent', parentMode: 'solo' }), false)
  assert.equal(isParentRun({ kind: 'parent', parentMode: 'coordinate' }), true)
  noteRunKind({ taskId: 'solo1', kind: 'parent', parentMode: 'solo' })
  assert.equal(isParentTask({ id: 'solo1', parent: true }), false)
  // 转到全能对话里跑的子任务是同一个 taskId、没有 parentMode：不能把记录盖掉
  noteRunKind({ taskId: 'solo1', kind: 'parent', conversation: false })
  assert.equal(isParentTask({ id: 'solo1', parent: true }), false)
  // 中途换成协调器、再换回来，按最近一轮的模式算
  noteRunKind({ taskId: 'solo1', kind: 'parent', parentMode: 'coordinate', conversation: true })
  assert.equal(isParentTask({ id: 'solo1', parent: true }), true)
  noteRunKind({ taskId: 'solo1', kind: 'parent', parentMode: 'solo', conversation: true })
  assert.equal(isParentTask({ id: 'solo1', parent: true }), false)
})

test('老的全能对话续接时更正一次「交给子对话」；新开的、协调器和派出的子任务不带', () => {
  const run = { taskId: 'old', kind: 'parent', parentMode: 'solo', conversation: true, resume: true }
  assert.equal(soloNote({ ...run, conversation: false }), undefined)
  assert.equal(soloNote(run), SOLO_NOTE)
  assert.equal(soloNote(run), undefined, '只带一次')
  assert.equal(soloNote({ ...run, taskId: 'new', resume: false }), undefined)
  assert.equal(soloNote({ ...run, taskId: 'new' }), undefined, '新开的说明本来就是对的，续接也不用更正')
  assert.equal(soloNote({ ...run, taskId: 'co', parentMode: 'coordinate' }), undefined)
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
