import assert from 'node:assert/strict'
import test from 'node:test'
import { designStages, runningStage, type StageInput } from './design-stages.ts'

const base: StageInput = { concepts: 0, approved: false, hasTree: false }
const states = (i: Partial<StageInput>) => designStages({ ...base, ...i }).map((s) => `${s.id}:${s.state}`)

test('新设计：五步，原画是当前', () => {
  assert.deepEqual(states({}), ['concept:current', 'parts:todo', 'ui:todo', 'images:todo', 'export:todo'])
})

test('走原画流程：部件图出好后当前是白模，白模确认后是生图，出完到导出', () => {
  assert.deepEqual(states({ concepts: 3, approved: true }).slice(0, 2), ['concept:done', 'parts:current'])
  assert.deepEqual(states({ concepts: 3, approved: true, parts: 'review' }).slice(0, 4), [
    'concept:done',
    'parts:done',
    'ui:current',
    'images:todo',
  ])
  assert.deepEqual(states({ concepts: 3, approved: true, parts: 'confirmed' }).slice(2, 4), [
    'ui:done',
    'images:current',
  ])
  assert.deepEqual(states({ concepts: 3, approved: true, parts: 'built' }).slice(3), ['images:done', 'export:current'])
})

test('不出原画直接搭界面：原画、部件图、生图记为跳过', () => {
  assert.deepEqual(states({ hasTree: true }), [
    'concept:skipped',
    'parts:skipped',
    'ui:done',
    'images:skipped',
    'export:current',
  ])
})

test('转圈的是这一轮真正在做的那一步', () => {
  const r = (o: Partial<Parameters<typeof runningStage>[0]>) =>
    runningStage({ running: true, approved: false, hasTree: false, ...o })
  assert.equal(r({ phase: 'design' }), 'concepts')
  assert.equal(r({ phase: 'concepts' }), 'concepts')
  assert.equal(r({ phase: 'parts', approved: true }), 'parts')
  assert.equal(r({ phase: 'design', approved: true }), 'parts', '还没有部件图：AI 在列部件清单')
  assert.equal(r({ phase: 'design', approved: true, parts: 'sheets' }), 'ui')
  assert.equal(r({ phase: 'design', approved: true, parts: 'confirmed' }), 'images')
  assert.equal(r({ phase: 'images', approved: true, parts: 'confirmed' }), 'images')
  assert.equal(r({ phase: 'design', hasTree: true }), 'ui')
  assert.equal(runningStage({ running: false, approved: false, hasTree: false }), undefined)
  assert.equal(states({ running: 'concepts' })[0], 'concept:busy')
})
