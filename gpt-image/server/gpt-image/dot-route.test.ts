import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { agentDot, DotMemo, dotPrompt, dotRoute, kindOfPurpose, normDotUrl } from './dot-route.ts'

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

test('Agent 工具走 Dot：参数 dot_url 不依赖插件设置，给过一次记住；via=chatgpt 不走', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'gi-dot-'))
  const memo = new DotMemo(dir)
  const url = 'https://chatgpt.com/dots/abc'
  assert.equal(agentDot({ via: 'dot' }, {}, memo), 'missing')
  assert.equal(agentDot({ blender_model: true }, {}, memo), 'missing')
  assert.equal(agentDot({}, {}, memo), undefined, '没设置、没参数时 auto 走普通对话')
  assert.equal(agentDot({ dot_url: url }, {}, memo), url, '传了 dot_url 就走 Dot')
  assert.equal(agentDot({ via: 'chatgpt', dot_url: url }, {}, memo), undefined)
  assert.equal(agentDot({ blender_model: true }, {}, memo), url, '记住上次给的')
  assert.equal(agentDot({}, {}, memo), undefined, '记住的链接不改变 auto 的默认')
  assert.equal(agentDot({ via: 'dot' }, { dotUrl: 'https://chatgpt.com/dots/set' }, memo), 'https://chatgpt.com/dots/set', '设置优先于记住的')
  assert.equal(agentDot({}, { dotMode: 'all' }, memo), url, '设置全部走 Dot 但没填链接时用记住的')
  assert.equal(normDotUrl('https://example.com/dots/x'), undefined)
  assert.equal(normDotUrl('not a url'), undefined)
})
