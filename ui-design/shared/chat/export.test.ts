import assert from 'node:assert/strict'
import test from 'node:test'
import { designChatMarkdown } from './export.ts'
import type { DesignMessage } from '../design.ts'

test('导出对话：用户的话、AI 的思考、工具入参输出和说明按顺序写下来，进行中的一轮也带上', () => {
  const msgs = [
    { id: '1', role: 'user', text: '做一个背包', at: 'T1' },
    {
      id: '2',
      role: 'agent',
      text: '',
      at: 'T2',
      run: { cli: 'claude', model: 'm', effort: 'high' },
      parts: [
        {
          text: '好了',
          thinking: '先搭格子',
          tools: [{ name: 'MCP', label: 'edit_tree', input: '{"a":1}', output: 'ok' }],
        },
      ],
    },
  ] as DesignMessage[]
  const md = designChatMarkdown('背包', msgs, {
    status: 'running',
    phase: 'design',
    text: '',
    parts: [{ text: '还在改', tools: [] }],
  } as never)
  assert.match(md, /# 背包 · AI 对话/)
  assert.match(md, /## 用户 · T1\n\n做一个背包/)
  assert.match(md, /> 先搭格子/)
  assert.match(md, /工具：MCP edit_tree[\s\S]*\{"a":1\}[\s\S]*ok/)
  assert.match(md, /进行中[\s\S]*还在改/)
})
