import assert from 'node:assert/strict'
import { test } from 'node:test'
import { dotPrompt, dotRoute, kindOfPurpose } from './dot-route.ts'

test('dotRoute：默认不走 Dot；全部走；按种类勾选', () => {
  const url = 'https://chatgpt.com/dots/abc'
  assert.equal(dotRoute({}, 'concept'), undefined)
  assert.equal(dotRoute({ dotMode: 'all', dotUrl: url }, 'agent'), url)
  // 按种类：原画、部件图默认勾上，单张图、Agent 默认不勾
  assert.equal(dotRoute({ dotMode: 'pick', dotUrl: url }, 'concept'), url)
  assert.equal(dotRoute({ dotMode: 'pick', dotUrl: url }, 'image'), undefined)
  assert.equal(dotRoute({ dotMode: 'pick', dotUrl: url, dotConcept: false }, 'concept'), undefined)
  assert.equal(dotRoute({ dotMode: 'pick', dotUrl: url, dotAgent: true }, 'agent'), url)
  // 要走 Dot 却没填链接：交给调用方报错
  assert.equal(dotRoute({ dotMode: 'all' }, 'image'), 'missing')
})

test('kindOfPurpose / dotPrompt', () => {
  assert.equal(kindOfPurpose('concept'), 'concept')
  assert.equal(kindOfPurpose('sheets'), 'parts')
  assert.equal(kindOfPurpose(undefined), 'image')
  assert.match(dotPrompt('画一只猫'), /不要反问[\s\S]*画一只猫$/)
})
