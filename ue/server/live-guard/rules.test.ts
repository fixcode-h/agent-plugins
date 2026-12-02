import assert from 'node:assert/strict'
import test from 'node:test'
import type { HistoryItem } from '../types.ts'
import { changesText, isLiveCodingCall, liveCodingBan, openChanges } from './rules.ts'

test('Live Coding：只认说了它又在禁止它的那一行', () => {
  assert.equal(
    liveCodingBan('# 规则\n- 改 C++ 后不要用 Live Coding，关编辑器编译\n'),
    '改 C++ 后不要用 Live Coding，关编辑器编译',
  )
  assert.equal(liveCodingBan('Never use livecoding here'), 'Never use livecoding here')
  assert.equal(liveCodingBan('- Live Coding 快捷键是 Ctrl+Alt+F11'), '')
  assert.ok(isLiveCodingCall('mcp__ue__ue_editor', { action: 'livecoding' }))
  assert.ok(!isLiveCodingCall('ue_editor', { action: 'pie_start' }))
})

test('收尾对账：只列这个对话改的、能撤、没撤、成功的', () => {
  const at = '2026-12-02T10:11:12.000Z'
  const base = { at, op: 'set', ok: true, undo: { op: 'set', args: {} } }
  const items = [
    { ...base, id: '1', summary: 'HP=1', actor: { kind: 'agent', taskId: 't1' } },
    { ...base, id: '2', summary: '撤过了', actor: { kind: 'agent', taskId: 't1' }, undone: 'x' },
    { ...base, id: '3', summary: '别的对话', actor: { kind: 'agent', taskId: 't2' } },
    { ...base, id: '4', summary: '用户改的', actor: { kind: 'user' } },
    { ...base, id: '5', summary: '没成功', actor: { kind: 'agent', taskId: 't1' }, ok: false },
    { at, id: '6', op: 'call', ok: true, summary: '撤不了', actor: { kind: 'agent', taskId: 't1' } },
  ] as HistoryItem[]
  const open = openChanges(items, 't1')
  assert.deepEqual(
    open.map((x) => x.id),
    ['1'],
  )
  assert.match(changesText(open), /改过 1 处.*\n- HP=1（10:11:12）/)
})
