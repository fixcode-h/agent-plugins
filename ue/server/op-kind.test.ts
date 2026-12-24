// 一次操作归哪一档权限、怎么撤回（纯函数）。
// 用法（在仓库根）：node scripts/test.mjs ue server/op-kind.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { describe } from './op-describe.ts'
import { dryRunNeeds, isLevelPath, kindOf, wantsAssets } from './op-kind.ts'
import { undoOf } from './op-undo.ts'

const PIE = '/Game/Maps/UEDPIE_0_Town.Town:PersistentLevel.BP_Hero_C_1'

test('归档：批量改资源是改资源，删除单独一档，控制台里的 py 按执行 Python 算', () => {
  assert.equal(kindOf('set', { paths: ['/Game/A'] }), 'asset')
  assert.equal(kindOf('set', { items: [{ path: PIE }] }), 'runtime')
  assert.equal(kindOf('set', { path: '/Game/A', dryRun: true }), 'read')
  assert.equal(kindOf('asset.delete', {}), 'delete')
  assert.equal(kindOf('asset.delete', { dryRun: true }), 'read')
  assert.equal(kindOf('console', { command: 'py x.py' }), 'python')
  assert.equal(kindOf('console', { command: 'stat fps' }), 'runtime')
  assert.ok(wantsAssets('get', { paths: ['/Game/A'] }))
  assert.ok(!wantsAssets('get', { path: PIE }))
})

test('演练：旧 UELink 会当成真改的，要先核对版本', () => {
  assert.equal(dryRunNeeds('set', { dryRun: true }), '2.29.0')
  assert.equal(dryRunNeeds('set', {}), undefined)
  assert.equal(dryRunNeeds('datatable.set', { dryRun: true, row: 'A' }), '2.29.0')
  assert.equal(dryRunNeeds('datatable.set', { dryRun: true, row: ['A', 'B'] }), undefined)
  assert.equal(dryRunNeeds('bp.edit', { dryRun: true }), undefined)
})

test('关卡里的对象：编辑器打开的关卡算改资源，PIE 里的不算', () => {
  assert.ok(isLevelPath('/Game/Maps/Town.Town:PersistentLevel.Lamp'))
  assert.ok(!isLevelPath(PIE))
  assert.ok(!isLevelPath('/Game/BP_A'))
})

test('撤回：只带定位用的参数和原来那个世界', () => {
  const back = undoOf('set', { path: PIE, prop: 'HP', value: 5, where: 3 }, { prev: 3, value: 5 }, 'pie1')
  assert.deepEqual(back.undo, { op: 'set', args: { path: PIE, prop: 'HP', value: 3, world: 'pie1' } })
  assert.ok(undoOf('set', { path: PIE, prop: 'HP', value: 5, where: 9 }, { prev: 3, skipped: true }, '').noUndo)
  assert.ok(undoOf('set', { path: PIE, prop: 'List', array: 'add' }, { prev: [] }, '').noUndo)
})

test('撤回：资源没有事务 id 时也按原值设回去，不叫人用「放弃改动」（那会连别的没保存的改动一起丢）', () => {
  const args = { path: '/Game/DA_X', prop: 'Hp', value: 5 }
  // 资源不记世界：记了 PIE 的，停了就撤不回
  assert.deepEqual(undoOf('set', args, { prev: 3, value: 5 }, 'pie1').undo, {
    op: 'set',
    args: { path: '/Game/DA_X', prop: 'Hp', value: 3, world: '' },
  })
  assert.equal(undoOf('set', args, { prev: 3, tx: 'T1' }, '').undo?.op, 'asset.undo')
  // 本来就是这个值：挂了撤回的话，之后点它会把别人后来改的值冲掉
  assert.ok(undoOf('set', args, { prev: 5, unchanged: true }, '').noUndo)
  // 什么都没改的不能叫人去「放弃改动」：会丢掉这个包里别的没保存的改动
  const same = { unchanged: true }
  for (const [op, a] of [
    ['bp.edit', { path: '/Game/BP_A' }],
    ['datatable.set', { path: '/Game/DT_A', row: 'R1' }],
    ['set', { ...args, array: 'remove' }],
  ] as const)
    assert.equal(undoOf(op, a, same, '').noUndo, '没有改动，不用撤回')
})

test('撤回：存盘和删除用写盘前的备份，没备份时说清用版本管理', () => {
  assert.deepEqual(undoOf('asset.save', {}, {}, '', '/b/1').undo, { op: 'backup.restore', args: { dir: '/b/1' } })
  assert.deepEqual(undoOf('asset.delete', { path: '/Game/A' }, {}, '', '/b/2').undo?.op, 'backup.restore')
  assert.ok(undoOf('asset.save', {}, {}, '').noUndo)
  // 改名：原位置空出来了就能改回去，留了重定向器的不行
  assert.deepEqual(undoOf('asset.rename', { path: '/Game/A', to: '/Game/B' }, { oldRemoved: true }, '').undo, {
    op: 'asset.rename',
    args: { path: '/Game/B', to: '/Game/A' },
  })
  assert.ok(undoOf('asset.rename', { path: '/Game/A', to: '/Game/B' }, { redirector: true }, '').noUndo)
})

test('批量的操作记录写清是哪些资源，不写成 undefined', () => {
  const paths = ['/Game/A', '/Game/B', '/Game/C', '/Game/D']
  for (const text of [
    describe('bp.compile', { paths }),
    describe('set', { items: paths.map((path, i) => ({ path, value: i })), prop: 'HP' }),
    describe('asset.delete', { paths: ['/Game/A'] }),
  ]) {
    assert.match(text, /\/Game\/A/)
    assert.doesNotMatch(text, /undefined/)
  }
})
