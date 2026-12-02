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

test('子任务 run 场景文件：面板能转交时交给主对话跑，带上期望和为什么；没有 scenario、旧面板照旧拒', async () => {
  const { childHandoff } = await import('./gt-child.ts')
  let got: Record<string, unknown> | undefined
  const askParent = async (req: Record<string, unknown>) => {
    got = req
    return { ok: true, info: '已交给父对话跑。' }
  }
  const r = await childHandoff(
    { action: 'run', scenario: 'regression/home/color.json', expect: 'red', why: '改前复现' },
    { askParent } as never,
  )
  assert.equal(r?.isError, false)
  assert.match(r!.text, /已交给主对话跑 regression\/home\/color\.json/)
  assert.equal(got?.scenario, 'regression/home/color.json')
  assert.equal(got?.expect, 'red')
  assert.match(
    String(got?.text),
    /请在主对话跑：ue_gametest action=run scenario=regression\/home\/color\.json\n期望：改前应当失败/,
  )
  assert.equal(await childHandoff({ action: 'run', steps: [] }, { askParent } as never), undefined)
  assert.equal(await childHandoff({ action: 'run', scenario: 'a.json' }, {}), undefined)
})
