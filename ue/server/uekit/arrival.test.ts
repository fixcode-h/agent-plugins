// 到达判断的换算（面板 ADR 0093）：gt.resolve 的结果 / 报错 → 卡片上的几行。
// 用法：node --test ue/server/uekit/arrival.test.ts
import assert from 'node:assert/strict'
import { before, test } from 'node:test'
import type { PluginServerContext } from '../../../sdk/server.ts'
import { setCtx } from '../util.ts'
import { arrivalState } from './arrival-state.ts'

before(() =>
  setCtx({
    t: (zh: string, vars?: Record<string, string | number>) =>
      zh.replace(/\{(\w+)\}/g, (_, k: string) => String(vars?.[k] ?? '')),
  } as unknown as PluginServerContext),
)

const conds = [
  { label: '家装界面打开', cond: {} },
  { label: '选中台面', cond: {} },
]

test('没有游戏世界：要 PIE 的、地图、条件都没成立，原因写在 actual 里', () => {
  const s = arrivalState({ pie: true, map: 'Dun_Home' }, conds, { error: '没有游戏世界（PIE 没开）' })
  assert.equal(s.arrived, false)
  assert.deepEqual(
    s.items.map((x) => [x.label, x.ok]),
    [
      ['在 PIE / 游戏里', false],
      ['地图含 Dun_Home', false],
      ['家装界面打开', false],
      ['选中台面', false],
    ],
  )
  assert.equal(s.items[2].actual, '没有游戏世界')
})

test('逐条成立；没成立的写出差在哪；全部成立时带现场', () => {
  const half = arrivalState({ map: 'dun_home' }, conds, {
    map: '/Game/Maps/Dun_Home_P',
    conds: [
      { id: 'c0', holds: true },
      { id: 'c1', holds: false, parts: [{ path: 'Selected.Name', holds: false, actual: 'None' }] },
    ],
  })
  assert.equal(half.arrived, false)
  assert.equal(half.items[0].ok, true)
  assert.equal(half.items[2].actual, 'Selected.Name=None')
  assert.equal(half.snapshot, undefined)
  const all = arrivalState({ map: 'dun_home' }, conds, {
    map: '/Game/Maps/Dun_Home_P',
    conds: [
      { id: 'c0', holds: true },
      { id: 'c1', holds: true },
    ],
  })
  assert.equal(all.arrived, true)
  assert.equal(all.snapshot?.map, '/Game/Maps/Dun_Home_P')
})
