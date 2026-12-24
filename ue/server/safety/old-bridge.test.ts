// UELink 2.29 之前的编辑器缺的几样保护在面板这边补：改蓝图后的提醒、前后比对没保存的包。
// 用法（在仓库根）：node scripts/test.mjs ue server/safety/old-bridge.test.ts
import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { cleanupFakes, fakeProject, fakeUe } from '../test-kit/fake-ue.ts'
import { oldEditNote, withDirtyDiff } from './old-bridge.ts'

after(cleanupFakes)

const connect = [{ op: 'connect', from: 'a.then', to: 'b.exec' }]

test('旧 UELink 上会断线、删东西的蓝图修改都带提醒：工具说明写着「会顶掉就失败」，没报错会被当成没断', () => {
  const old = { bridge: '2.28.0' }
  assert.match(oldEditNote(old, 'bp.edit', { ops: connect }) ?? '', /2\.28\.0.*connect.*没报错不等于没断/)
  // 批量的 ops 写在外面一份、或每一项各写一份
  assert.match(
    oldEditNote(old, 'bp.edit', { items: [{ path: '/Game/A', ops: [{ op: 'reparent' }] }] }) ?? '',
    /reparent/,
  )
  assert.match(
    oldEditNote(old, 'bp.edit', { ops: [{ op: 'set_variable', name: 'HP', type: 'float' }] }) ?? '',
    /set_variable/,
  )
  // 不断线的、新版自己会拦的不啰嗦
  assert.equal(oldEditNote(old, 'bp.edit', { ops: [{ op: 'set_variable', name: 'HP', default: 1 }] }), undefined)
  assert.equal(oldEditNote({ bridge: '2.29.0' }, 'bp.edit', { ops: connect }), undefined)
})

test('前后比对没保存的包：执行前没问到时不比，不然你手动改的全会记到这个对话名下', async () => {
  const p = await fakeProject()
  let asked = 0
  let broken = false
  const { card } = await fakeUe(p, {
    reply: () => {
      asked++
      if (broken && asked === 1) return { ok: false, error: '忙' }
      const items = asked === 1 ? ['/Game/User'] : ['/Game/User', '/Game/New']
      return { ok: true, items: items.map((x) => ({ package: x })) }
    },
  })
  assert.deepEqual(await withDirtyDiff(card, async () => 1), { res: 1, dirtied: ['/Game/New'] })
  asked = 0
  broken = true
  assert.deepEqual(await withDirtyDiff(card, async () => 2), { res: 2, dirtied: [] })
})
