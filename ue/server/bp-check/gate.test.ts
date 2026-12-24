// 保存前编译的结论：说不清编没编过的不放行（以前当成通过，坏蓝图存进了磁盘）。
// 用法（在仓库根）：node scripts/test.mjs ue server/bp-check/gate.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ReportStep } from '../batch/undo.ts'
import { compilable, gateMessage, judgeCompile } from './gate.ts'

const step = (path: string, over: Partial<ReportStep>): ReportStep => ({
  op: 'bp.compile',
  state: 'ok',
  args: { path },
  result: { compile: { status: 'ok' } },
  ...over,
})

test('全编过了才放行，不是蓝图的不算', () => {
  const v = judgeCompile(
    ['/Game/A', '/Game/T'],
    [
      step('/Game/A.A', {}),
      step('/Game/T.T', { state: 'failed', error: '/Game/T.T 不是蓝图（是 Texture2D）', result: undefined }),
    ],
  )
  assert.deepEqual(v, { bad: [], affected: [], compiled: 1 })
  assert.equal(gateMessage(v), undefined)
})

test('没有结果、被取消、只找到包、没有编译状态：都不放行', () => {
  const bad = (pkg: string, steps: ReportStep[]) => judgeCompile([pkg], steps).bad.length
  assert.equal(bad('/Game/A', []), 1)
  assert.equal(bad('/Game/A', [step('/Game/A', { state: 'skipped' })]), 1)
  assert.equal(bad('/Game/A', [step('/Game/A', { state: 'failed', error: '/Game/A 不是蓝图（是 Package）' })]), 1)
  assert.equal(bad('/Game/A', [step('/Game/A', { result: {} })]), 1)
  assert.equal(bad('/Game/A', [step('/Game/A', { result: { compile: { status: 'error', errors: 2 } } })]), 1)
  assert.match(gateMessage(judgeCompile(['/Game/A'], [])) ?? '', /整批没有保存/)
})

test('用到它的蓝图被弄坏了：默认不存，确认本来就坏的才放行', () => {
  const v = judgeCompile(
    ['/Game/A'],
    [
      step('/Game/A.A', {
        result: {
          compile: {
            status: 'ok',
            affected: [
              { path: '/Game/B.B', status: 'error' },
              { path: '/Game/C.C', status: 'ok' },
            ],
          },
        },
      }),
    ],
  )
  assert.equal(v.affected.length, 1)
  assert.match(gateMessage(v) ?? '', /\/Game\/B（用到了 \/Game\/A）/)
  assert.equal(gateMessage(v, true), undefined)
})

test('哪些包要编：引擎脚本、临时包、外部 Actor 不用', () => {
  assert.ok(compilable('/Game/A'))
  assert.ok(compilable('/MyPlugin/A'))
  for (const p of ['/Script/Engine', '/Temp/X', '/Game/__ExternalActors__/Town/0/AB']) assert.ok(!compilable(p), p)
})

test('网页上给用户看的说明不写工具名', () => {
  const v = judgeCompile(['/Game/A'], [step('/Game/A', { result: { compile: { status: 'error', errors: 2 } } })], null)
  const msg = gateMessage(v, false, true) ?? ''
  assert.match(msg, /\/Game\/A：2 个编译错误/)
  assert.doesNotMatch(msg, /ue_|report/)
})
