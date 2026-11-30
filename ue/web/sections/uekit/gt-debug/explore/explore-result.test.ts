import { test } from 'node:test'
import assert from 'node:assert/strict'
import { exploreOf, reproScript } from './explore-result.ts'

const payload = {
  explore: {
    seed: 7,
    clicks: 12,
    endedBy: 'problem',
    problems: [{ kind: 'error', message: 'LogTemp: Error: 坏了', atClick: 5 }],
    repro: {
      moves: 2,
      steps: [
        { action: 'click', target: { obj: '$a' } },
        { action: 'key', key: 'Escape' },
      ],
    },
  },
}

test('认得乱点回包，别的回包不认', () => {
  const e = exploreOf(payload)
  assert.equal(e?.clicks, 12)
  assert.equal(e?.problems[0].atClick, 5)
  assert.equal(exploreOf({ invoke: [] }), undefined)
  assert.equal(exploreOf(undefined), undefined)
})

test('存成脚本：乱点那步换成复现子图，后面的步骤去掉，准备和收尾留着', () => {
  const doc = {
    kind: 'gametest-scenario',
    schemaVersion: 5,
    name: '商店',
    tags: ['selftest', 'ui'],
    objects: { screen: { class: 'X' } },
    setup: [{ action: 'widget.add', class: 'X' }],
    steps: [
      { action: 'mark', text: 'a' },
      { action: 'explore', in: 'screen' },
      { action: 'mark', text: 'b' },
    ],
    teardown: [{ action: 'widget.remove', target: 'screen' }],
  }
  const out = reproScript(doc as never, ['steps', 1], exploreOf(payload)!, '复现') as Record<string, unknown>
  const steps = out.steps as Record<string, unknown>[]
  assert.equal(steps.length, 2)
  assert.equal(steps[1].action, 'group')
  assert.equal(steps[1].expectNoErrors, true)
  assert.equal((steps[1].do as unknown[]).length, 2)
  assert.deepEqual(out.tags, ['ui', 'explore-repro'])
  assert.ok(out.setup && out.teardown && out.objects)
  assert.equal(out.name, undefined)
  // 原脚本没被改
  assert.equal(doc.steps.length, 3)
})

test('存成脚本：对不上乱点那步时只放复现子图', () => {
  const doc = { steps: [{ action: 'mark', text: 'a' }] }
  const out = reproScript(doc as never, ['steps', 0], exploreOf(payload)!, '复现') as Record<string, unknown>
  assert.equal((out.steps as unknown[]).length, 1)
  assert.equal((out.steps as Record<string, unknown>[])[0].action, 'group')
})
