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
