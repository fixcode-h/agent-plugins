import assert from 'node:assert/strict'
import test from 'node:test'
import type { HistoryItem } from '../types.ts'
import { changesText, isLiveCodingCall, liveCodingBan, openChanges, unsavedText } from './rules.ts'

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
    // 改资源的不算「运行时状态没撤回」：以前混在一起，Agent 照着把刚改好的蓝图撤掉了
    {
      ...base,
      id: '7',
      summary: '改蓝图',
      actor: { kind: 'agent', taskId: 't1' },
      undo: { op: 'asset.undo', args: { tx: '1' } },
    },
    // 撤回那一步自己也记了一条、也能再撤：算进来就会叫 Agent 把试验值又改回去
    { ...base, id: '8', summary: '撤回 HP', actor: { kind: 'agent', taskId: 't1' }, undoOf: '2' },
    { at, id: '6', op: 'call', ok: true, summary: '撤不了', actor: { kind: 'agent', taskId: 't1' } },
  ] as HistoryItem[]
  const open = openChanges(items, 't1')
  assert.deepEqual(
    open.map((x) => x.id),
    ['1'],
  )
  assert.match(changesText(open), /改过 1 处.*\n- HP=1（10:11:12）/)
})

test('改了没保存的资源：提醒去保存，不是去撤', () => {
  const text = unsavedText(Array.from({ length: 12 }, (_, i) => `/Game/BP_${i}`))
  assert.match(text, /改过 12 个资源，还没保存/)
  assert.match(text, /还有 2 个/)
  assert.match(text, /ue_save 保存/)
})
