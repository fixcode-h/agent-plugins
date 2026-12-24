// 写操作的几道把关（纯函数）：分清资源还是运行时、危险命令、select 写错、动到了哪些包。
// 用法（在仓库根）：node scripts/test.mjs ue server/safety/rules.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ReportStep } from '../batch/undo.ts'
import { runsPython } from './commands.ts'
import { dangerIn, matchDanger } from './danger.ts'
import { deleteProblem, selectProblem } from './select-check.ts'
import { backgroundFor, isRuntimePath, itemPaths, objectPathOf, packageOf, targetKind } from './targets.ts'
import { isRuntimeChange, touchedBySteps, touchedPackages } from './touched.ts'

const PIE = '/Game/Maps/UEDPIE_0_Town.Town:PersistentLevel.BP_Hero_C_1'

test('批量也分得清资源和运行时：以前只看 path，paths / items 全当成运行时', () => {
  assert.equal(targetKind({ path: '/Game/A/BP_X' }), 'asset')
  assert.equal(targetKind({ path: PIE }), 'runtime')
  assert.equal(targetKind({ paths: ['/Game/A', '/Game/B'] }), 'asset')
  assert.equal(targetKind({ items: [{ path: '/Game/A' }, { path: PIE }] }), 'mixed')
  assert.ok(isRuntimePath('/Engine/Transient.GameEngine_0'))
  assert.ok(!isRuntimePath('/Game/A/BP_X.BP_X:Comp'))
  assert.deepEqual(itemPaths({ items: [{ path: '/Game/B', to: '/Game/C' }] }), ['/Game/B'])
  assert.equal(packageOf('/Game/A/BP_X.BP_X_C:Sub'), '/Game/A/BP_X')
  assert.equal(objectPathOf('/Game/A/BP_X'), '/Game/A/BP_X.BP_X')
  assert.equal(objectPathOf('/Game/A/BP_X.BP_X'), '/Game/A/BP_X.BP_X')
})

test('危险命令：竖线串起来的、引号包着的都认，设置删短了退出和崩溃照样问', () => {
  assert.equal(matchDanger('stat fps', ''), undefined)
  assert.equal(matchDanger('stat fps | quit', 'nothing'), 'quit')
  assert.equal(matchDanger('  "quit" ', 'nothing'), 'quit')
  assert.equal(matchDanger('debug   crash', 'nothing'), 'debug crash*')
  assert.equal(matchDanger('open Town', ''), 'open *')
  assert.equal(matchDanger('open Town', 'quit'), undefined)
  assert.ok(runsPython('stat fps | py import unreal'))
  // defer 把后面那条排到这一帧末尾再跑，跑的还是那一条
  assert.equal(matchDanger('defer quit', 'nothing'), 'quit')
  assert.equal(matchDanger('Defer "debug crash"', 'nothing'), 'debug crash*')
  assert.ok(runsPython('defer defer py import unreal'))
  assert.equal(matchDanger('deferred.Enable 1', ''), undefined)
  assert.ok(!runsPython('pylon.Enable 1'))
})

test('危险命令：GM、函数库里转手执行的也认', () => {
  assert.equal(dangerIn('console', { command: 'quit' }, '')?.rule, 'quit')
  assert.equal(dangerIn('gm.run', { name: 'open', args: ['Town'] }, '')?.rule, 'open *')
  const viaLib = dangerIn(
    'editor.call',
    { class: 'KismetSystemLibrary', function: 'ExecuteConsoleCommand', args: { Command: 'quit' } },
    '',
  )
  assert.equal(viaLib?.rule, 'quit')
  assert.equal(
    dangerIn('editor.call', { class: 'KismetSystemLibrary', function: 'quit_editor' }, '')?.rule,
    'quit_editor',
  )
  assert.equal(dangerIn('call', { path: PIE, function: 'Jump' }, ''), undefined)
  // 批量：函数写在外面、参数在每一项里
  const many = {
    function: 'ConsoleCommand',
    items: [
      { path: PIE, args: ['stat fps'] },
      { path: PIE, args: ['exit'] },
    ],
  }
  assert.equal(dangerIn('call', many, '')?.rule, 'exit')
  // GameTest 的临时步骤：套在块里的、接口库里转手执行的
  const steps = [{ action: 'group', steps: [{ action: 'wait' }, { action: 'console', command: 'quit' }] }]
  assert.equal(dangerIn('gt.run', { steps }, '')?.rule, 'quit')
  const viaApi = { action: 'api', api: 'console.run', args: { cmd: 'open Town' } }
  assert.equal(dangerIn('gt.step', { step: viaApi }, '')?.rule, 'open *')
  assert.equal(dangerIn('gt.step', { step: { action: 'click', target: 'quit' } }, ''), undefined)
})

test('select 写错键名直接报错，不会退回整个 /Game', () => {
  assert.match(selectProblem({ folder: '/Game/A' }, false) ?? '', /不认识 folder/)
  assert.equal(selectProblem({ class: 'Blueprint' }, false), undefined)
  assert.match(selectProblem({ class: 'Blueprint' }, true) ?? '', /整个 \/Game/)
  assert.match(selectProblem({ class: 'Blueprint', path: '' }, true) ?? '', /整个 \/Game/)
  assert.equal(selectProblem({ class: 'Blueprint', path: '/Game/A' }, true), undefined)
  assert.match(selectProblem({ kind: 'actor' }, true) ?? '', /整个关卡/)
  assert.equal(selectProblem({ kind: 'actor', tag: 'Boss' }, true), undefined)
})

test('批量删除：数量对得上才删', () => {
  const two = ['/Game/A', '/Game/B']
  assert.equal(deleteProblem(two, { dryRun: true }), undefined)
  assert.match(deleteProblem(two, {}) ?? '', /选中 2 个/)
  assert.match(deleteProblem(two, { expect: 3 }) ?? '', /对不上/)
  assert.equal(deleteProblem(two, { expect: 2 }), undefined)
})

test('一次改动动到了哪些包：连带弄脏的、新建的、改名后的都算', () => {
  assert.deepEqual(
    touchedPackages('bp.edit', { path: '/Game/BP_A.BP_A' }, { dirtied: ['/Game/BP_A', '/Game/Child'] }),
    ['/Game/BP_A', '/Game/Child'],
  )
  assert.deepEqual(touchedPackages('asset.rename', { path: '/Game/A', to: '/Game/B' }, {}), ['/Game/A', '/Game/B'])
  assert.deepEqual(touchedPackages('asset.import', {}, { items: [{ file: 'x.png', objects: ['/Game/T_X.T_X'] }] }), [
    '/Game/T_X',
  ])
  assert.deepEqual(touchedPackages('set', { path: PIE }, {}), [])
})

test('没改到内容的不算动过：编译用户改了一半的蓝图后，它不能变成这个对话改的（之后放弃会不问就丢）', () => {
  assert.deepEqual(touchedPackages('bp.compile', { path: '/Game/BP_A' }, { dirtied: ['/Game/BP_Child'] }), [
    '/Game/BP_Child',
  ])
  assert.deepEqual(touchedPackages('set', { path: '/Game/A', where: 1 }, { prev: 2, skipped: true }), [])
  for (const op of ['set', 'bp.edit', 'datatable.set'])
    assert.deepEqual(touchedPackages(op, { path: '/Game/A' }, { prev: 2, unchanged: true }), [])
  // 强制删除：删掉的没东西要存了，被改掉引用的那几个要存
  assert.deepEqual(touchedPackages('asset.delete', { path: '/Game/A', force: true }, { dirtied: ['/Game/B'] }), [
    '/Game/B',
  ])
})

test('改关卡记到那张图上：漏了的话，不写 packages 的保存会说「不是这个对话改的」', () => {
  const lamp = '/Game/Maps/Town.Town:PersistentLevel.Lamp'
  // 图原来就有没保存的改动时 dirtied 里没有它
  assert.deepEqual(touchedPackages('set', { path: lamp }, { prev: 1, asset: true }), ['/Game/Maps/Town'])
  // 2.28 改关卡里的对象不标脏（asset: false）：没有东西要存
  assert.deepEqual(touchedPackages('set', { path: lamp }, { prev: 1, asset: false }), [])
  assert.deepEqual(touchedPackages('editor.spawn', {}, { actor: { path: lamp, level: '/Game/Maps/Town' } }), [
    '/Game/Maps/Town',
  ])
  assert.deepEqual(touchedPackages('editor.destroy', { actors: [lamp] }, { destroyed: [{ level: '/Game/Maps/A' }] }), [
    '/Game/Maps/A',
  ])
})

test('批量：从每一步的结果里收连带弄脏的，撤回了的和没做成的不算', () => {
  const step = (item: number, phase: string, state: ReportStep['state'], path: string, dirtied?: string[]) => ({
    ...{ item, phase, state, op: phase === 'compile' ? 'bp.compile' : 'bp.edit', args: { path } },
    result: { ...(dirtied && { dirtied }) },
  })
  const steps: ReportStep[] = [
    step(0, 'dryRun', 'ok', '/Game/A'),
    step(0, 'apply', 'ok', '/Game/A', ['/Game/A']),
    step(0, 'compile', 'ok', '/Game/A', ['/Game/Child']),
    step(1, 'apply', 'failed', '/Game/B'),
    step(2, 'apply', 'ok', '/Game/C'),
    step(2, 'undo', 'ok', '/Game/C'),
  ]
  assert.deepEqual(touchedBySteps('bp.edit', steps), ['/Game/A', '/Game/Child'])
})

test('资源操作发给后台编辑器：网页存着「编辑器」、同时有游戏在跑时也找得到它，点名游戏的不改', () => {
  const [ed, bg, game] = ['editor', 'background', 'game'].map((kind) => ({ kind }))
  assert.equal(backgroundFor([bg], { instance: 'editor' }), bg)
  assert.equal(backgroundFor([game, bg], undefined), bg)
  assert.equal(backgroundFor([game, bg], { instance: 'game' }), undefined)
  assert.equal(backgroundFor([game, bg], { instance: 42 }), undefined)
  assert.equal(backgroundFor([ed, bg], undefined), undefined)
  assert.equal(backgroundFor([game], undefined), undefined)
})

test('「运行时改动没撤回」只算运行时的：改资源、存盘的撤回不混进去', () => {
  assert.ok(isRuntimeChange({ undo: { op: 'set', args: { path: PIE } } }))
  assert.ok(isRuntimeChange({ undo: { op: 'cvar.set', args: { name: 't.MaxFPS' } } }))
  assert.ok(!isRuntimeChange({ undo: { op: 'set', args: { path: '/Game/A' } } }))
  assert.ok(!isRuntimeChange({ undo: { op: 'asset.undo', args: { tx: '1' } } }))
  assert.ok(!isRuntimeChange({ undo: { op: 'backup.restore', args: { dir: 'x' } } }))
  assert.ok(!isRuntimeChange({}))
})
