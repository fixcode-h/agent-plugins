import assert from 'node:assert/strict'
import test from 'node:test'
import { designStages, runningStage, type StageInput } from './design-stages.ts'

const base: StageInput = { concepts: 0, approved: false, hasTree: false }
const states = (i: Partial<StageInput>) => designStages({ ...base, ...i }).map((s) => `${s.id}:${s.state}`)

test('新设计：四步，原画是当前', () => {
  assert.deepEqual(states({}), ['concept:current', 'parts:todo', 'ui:todo', 'export:todo'])
})

test('走原画流程：确认模板后当前是拆件，件确认后是界面', () => {
  assert.deepEqual(states({ concepts: 3, approved: true, parts: 'review' }).slice(0, 3), [
    'concept:done',
    'parts:current',
    'ui:todo',
  ])
  assert.deepEqual(states({ concepts: 3, approved: true, parts: 'confirmed' }).slice(0, 3), [
    'concept:done',
    'parts:done',
    'ui:current',
  ])
})

test('不出原画直接搭界面：原画、拆件记为跳过', () => {
  assert.deepEqual(states({ hasTree: true }), ['concept:skipped', 'parts:skipped', 'ui:done', 'export:current'])
})

test('转圈的是这一轮真正在做的那一步：出原画时不再是界面在转', () => {
  const r = (o: Partial<Parameters<typeof runningStage>[0]>) =>
    runningStage({ running: true, approved: false, hasTree: false, ...o })
  assert.equal(r({ phase: 'design' }), 'concepts')
  assert.equal(r({ phase: 'concepts' }), 'concepts')
  assert.equal(r({ phase: 'parts', approved: true }), 'parts')
  assert.equal(r({ phase: 'design', approved: true, parts: 'review' }), 'parts')
  assert.equal(r({ phase: 'design', approved: true, parts: 'confirmed' }), 'design')
  assert.equal(r({ phase: 'design', hasTree: true }), 'design')
  assert.equal(runningStage({ running: false, approved: false, hasTree: false }), undefined)
  assert.equal(states({ running: 'concepts' })[0], 'concept:busy')
})
