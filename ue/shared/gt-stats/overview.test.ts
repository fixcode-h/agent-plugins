import assert from 'node:assert/strict'
import { test } from 'node:test'
import { agentStats, buildLines, lineState, skillSuggestPrompt, suggestions, totalsOf } from './overview.ts'
import { coverageOf, refsOf } from './coverage.ts'

const run = (o: string, extra: Record<string, unknown> = {}) => ({
  succeeded: o === 'p',
  ...(o === 'b' ? { outcome: 'blocked' } : o === 'a' ? { outcome: 'aborted' } : {}),
  durationMs: 1000,
  ...extra,
})
const hist = (marks: string, extra: Record<string, unknown> = {}) => [...marks].map((m) => run(m, extra))

test('线的状态：新坏、一直红、时好时坏、正常，前置不满足和被停止不算结论', () => {
  assert.equal(lineState(hist('fppp')).state, 'newBroken')
  assert.equal(lineState(hist('fbfa')).state, 'red')
  assert.equal(lineState(hist('ffff')).state, 'alwaysRed')
  assert.equal(lineState(hist('pfpp')).state, 'flaky')
  assert.equal(lineState(hist('pbpp')).state, 'ok')
  assert.equal(lineState(hist('bb')).state, 'none')
  // 换了一版脚本前后的来回不算时好时坏
  const changed = [run('f', { revision: 2 }), run('p', { revision: 1 }), run('f', { revision: 1 })]
  assert.equal(lineState(changed).state, 'newBroken')
  // 最近一次就是 flaky（失败后重跑过了）
  assert.equal(lineState([{ outcome: 'flaky' }, run('p')]).state, 'flaky')
})

test('人停的（GameTest 2.21.0 cancelled）：不算结论，矩阵那一格单独标出来', () => {
  const lines = buildLines({ 'a.json': [run('a', { cancelled: true }), run('p')] }, [
    { relativePath: 'a.json', name: 'A', tags: [] },
  ])
  assert.deepEqual(
    lines[0].cells.map((c) => [c.outcome, c.cancelled]),
    [
      ['aborted', true],
      ['passed', undefined],
    ],
  )
  assert.equal(lines[0].passRate, 1)
  assert.equal(lines[0].state, 'ok')
})

test('矩阵：删掉的脚本不进、按 tag 筛、按表跑的行单独一条、要先看的排前面', () => {
  const lines = buildLines(
    {
      'a.json': hist('pppp'),
      'b.json': hist('fppp'),
      'gone.json': hist('ffff'),
      'shop/buy.json#金币': hist('pf'),
    },
    [
      { relativePath: 'a.json', name: 'A', tags: ['smoke'] },
      { relativePath: 'b.json', name: 'B', tags: ['regression'] },
      { relativePath: 'shop/buy.json', name: '购买', tags: ['regression'] },
    ],
  )
  assert.deepEqual(
    lines.map((l) => [l.key, l.state]),
    [
      ['b.json', 'newBroken'],
      ['a.json', 'ok'],
      ['shop/buy.json#金币', 'ok'],
    ],
  )
  assert.equal(lines.find((l) => l.row)?.row, '金币')
  assert.equal(lines[0].passRate, 0.75)
  const reg = buildLines({ 'a.json': hist('p'), 'b.json': hist('f') }, [
    { relativePath: 'a.json', name: 'A', tags: ['smoke'] },
    { relativePath: 'b.json', name: 'B', tags: ['regression'] },
  ], 'regression')
  assert.deepEqual(reg.map((l) => l.key), ['b.json'])
})

test('总数：最近一轮的结论、通过率、耗时和上一轮比', () => {
  const lines = buildLines(
    { 'a.json': hist('pp'), 'b.json': hist('fp'), 'c.json': hist('bp') },
    ['a', 'b', 'c'].map((x) => ({ relativePath: `${x}.json`, name: x, tags: [] })),
  )
  const t = totalsOf(lines)
  assert.equal(t.passed, 1)
  assert.equal(t.failed, 1)
  assert.equal(t.blocked, 1)
  assert.equal(t.newBroken, 1)
  assert.equal(t.passRate, 0.5)
  assert.equal(t.durationMs, 3000)
  assert.equal(t.prevDurationMs, 3000)
})

test('Agent 常错：最近 7 天的错误码排前 5，到第一次通过的平均回合', () => {
  const now = Date.UTC(2026, 10, 30)
  const old = now - 10 * 86_400_000
  const s = 'bag/use.json'
  const stats = agentStats(
    [
      { t: 'v', at: old, s, codes: ['var_undefined'] },
      { t: 'v', at: now - 1000, s, codes: ['ref_ambiguous', 'ref_ambiguous'], msgs: { ref_ambiguous: '命中 3 个' } },
      { t: 'v', at: now - 900, s, codes: ['ref_ambiguous'] },
      { t: 'v', at: now - 800, s, codes: ['ref_ambiguous'] },
      { t: 'r', at: now - 700, s },
      { t: 'f', at: now - 600, s, c: 'locate' },
      { t: 'r', at: now - 500, s },
      { t: 'p', at: now - 400, s },
      { t: 'f', at: now - 300 },
    ],
    now,
  )
  assert.deepEqual(stats.top, [{ code: 'ref_ambiguous', count: 3, example: '命中 3 个' }])
  assert.deepEqual(stats.failCats, { locate: 1, unknown: 1 })
  assert.equal(stats.runs, 2)
  assert.deepEqual(stats.firstPass, { scripts: 1, validateFails: 4, runs: 2 })
  assert.equal(suggestions(stats).length, 1)
  assert.match(skillSuggestPrompt(suggestions(stats), 7), /ref_ambiguous：3 次，例：命中 3 个/)
})

test('覆盖：脚本里引用的 WBP（去 _C）和 gm.run 的 GM 算碰过', () => {
  const doc = {
    objects: { shop: { class: 'WBP_Shop_C' } },
    steps: [
      { action: 'ui.click', target: { class: 'Button', in: { obj: { class: 'WBP_Confirm' } } } },
      { action: 'gm.run', gm: { kind: 'lua', name: 'AddGold' } },
    ],
  }
  assert.deepEqual([...refsOf(doc).wbp].sort(), ['wbp_confirm', 'wbp_shop'])
  const c = coverageOf([doc], ['WBP_Shop_C', 'WBP_Confirm', 'WBP_Bag'], ['AddGold', 'Heal'])
  assert.deepEqual([c.wbp.touched, c.wbp.total, c.wbp.untouched], [2, 3, ['WBP_Bag']])
  assert.deepEqual([c.gm.touched, c.gm.total, c.gm.untouched], [1, 2, ['Heal']])
})
