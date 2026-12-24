// 回归脚本覆盖：covers / tags 找脚本、改文件后提示（只认 covers）、ue_lua 手搓提醒一次、默认不问；开了询问时收尾前问一次（子对话等评审修完）（碰杯 SHIPPING 宏对话复盘 V5/V7/V8，用户 2026-12-09）
// 用法：node --test ue/server/uekit/gt-covers/covers.test.ts
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { before, beforeEach, test } from 'node:test'
import type { HookInput, PluginServerContext } from '../../../../sdk/server.ts'
import { setCtx } from '../../util.ts'
import { noteRunKind } from '../gt-parent.ts'
import { clearCoversCache, findCovers } from './find.ts'
import { calledFns, coversAfterEdit, coversBeforeAsk, coversBeforeEnd, coversBeforeLua } from './hooks.ts'
import { notePass, resetCoversState, reviewOf } from './state.ts'

let root = ''
let scen = ''
before(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'ue-gt-covers-'))
  setCtx({ dataDir: path.join(root, 'data'), t: (zh: string) => zh } as unknown as PluginServerContext)
  scen = path.join(root, 'docs', 'GameTest')
  await mkdir(path.join(scen, 'regression', 'cg'), { recursive: true })
  const w = (rel: string, doc: unknown) => writeFile(path.join(scen, rel), JSON.stringify(doc))
  await w('regression/cg/碰杯.json', {
    schemaVersion: 5,
    name: '碰杯',
    covers: ['**/ClinkGlasses/**', 'Source/Game/Clink*.cpp'],
    steps: [],
  })
  await w('regression/cg/背包.json', { schemaVersion: 5, tags: ['regression', 'Bag'], steps: [] })
  // 示例脚本（UE 插件自带的 ForgeSample）：不算覆盖任何代码
  await w('ForgeSample-流程脚本.json', { schemaVersion: 5, tags: ['sample', 'assetforge'], steps: [] })
  await w('_settings.json', { covers: ['**'], steps: [] })
  await w('lib.json', { covers: ['**'] })
})
beforeEach(() => {
  clearCoversCache()
  resetCoversState()
})

test('covers 通配和 tags 猜：写了 covers 的排前面，场景根里的文件不算改动', async () => {
  const hits = await findCovers(root, scen, [
    'Content/Script/ClinkGlasses/ClinkSystem.lua',
    path.join(root, 'Source', 'Game', 'ClinkActor.cpp'),
    'Content/Script/Bag/BagUI.lua',
    'Plugins/AssetForge/Source/A.cpp',
    'docs/GameTest/regression/cg/碰杯.json',
  ])
  assert.deepEqual(
    hits.map((h) => [h.scenario, h.by, h.files.length]),
    [
      ['regression/cg/碰杯.json', 'covers', 1],
      ['regression/cg/背包.json', 'tags', 1],
    ],
  )
  assert.deepEqual(await findCovers(root, scen, ['docs/GameTest/regression/cg/碰杯.json']), [])
})

const input = (over: Partial<HookInput>): HookInput => ({
  event: 'tool.after',
  // 默认是子对话：GameTest 在子对话里跑（父对话交给子对话，见下面单独的用例）
  task: { id: 't1', title: '', parent: false },
  project: { id: 'p1', path: root },
  agent: { id: 'a', name: 'a' },
  cli: 'claude',
  ...over,
})

test('改到覆盖文件提示一次 → ue_lua 调业务函数拦一次 → 没跑通过结束拦一次 → 跑通过后放行', async () => {
  const find = (_: HookInput, files: string[]) => findCovers(root, scen, files)
  const edit = input({
    tool: { kind: 'edit', name: 'Edit', input: { file_path: 'Content/Script/ClinkGlasses/A.lua' } },
  })
  const first = await coversAfterEdit(edit, find, true)
  assert.match(first?.context ?? '', /scenario=regression\/cg\/碰杯\.json/)
  assert.equal(await coversAfterEdit(edit, find, true), undefined, '同一份脚本不重复提示')

  const lua = (code: string) =>
    input({ event: 'tool.before', tool: { kind: 'any', name: 'mcp__ue__ue_lua', input: { action: 'exec', code } } })
  assert.equal(coversBeforeLua(lua('return Clink:GetState()')), undefined, '只读不拦')
  assert.equal(coversBeforeLua(lua('Clink:StartClink(1)'))?.deny, true)
  assert.equal(coversBeforeLua(lua('Clink:StartClink(1)')), undefined, '只提醒一次')

  const end = input({ event: 'turn.beforeEnd' })
  notePass('p1', 'regression/cg/碰杯.json', false)
  assert.equal(coversBeforeEnd(end, true)?.block, true)
  assert.equal(coversBeforeEnd(end, true), undefined, '只拦一次')

  // 又改了一次：重新要求跑；跑通过后不拦
  await coversAfterEdit(edit, find, true)
  notePass('p1', 'regression/cg/碰杯.json', true)
  assert.equal(coversBeforeEnd(end, true), undefined)
})

test('父对话：改到覆盖文件提醒交给子对话跑，不拦收尾', async () => {
  const find = (_: HookInput, files: string[]) => findCovers(root, scen, files)
  const parent = { id: 'c1', title: '', parent: true }
  const edit = input({
    task: parent,
    tool: { kind: 'edit', name: 'Edit', input: { file_path: 'Content/Script/ClinkGlasses/A.lua' } },
  })
  const first = await coversAfterEdit(edit, find, true)
  assert.match(first?.context ?? '', /你是父对话也不在这里跑：用户要跑时交给子对话/)
  assert.equal(coversBeforeEnd(input({ task: parent, event: 'turn.beforeEnd' }), true), undefined)
})

test('全能对话：自己跑不交给子对话；默认只让回复里提一句、不拦；开了询问收尾前问一次（用户 2026-12-24）', async () => {
  const find = (_: HookInput, files: string[]) => findCovers(root, scen, files)
  const solo = { id: 's1', title: '', parent: true }
  noteRunKind({ taskId: 's1', kind: 'parent', parentMode: 'solo' })
  const edit = input({
    task: solo,
    tool: { kind: 'edit', name: 'Edit', input: { file_path: 'Content/Script/ClinkGlasses/A.lua' } },
  })
  const off = (await coversAfterEdit(edit, find))?.context ?? ''
  assert.match(off, /用户这一轮没要你在游戏里验证，就不要跑/)
  assert.doesNotMatch(off, /子对话/)
  const run = input({
    event: 'tool.before',
    task: solo,
    tool: { kind: 'any', name: 'mcp__ue__ue_gametest', input: { action: 'run', scenario: 'a.json' } },
  })
  assert.equal(coversBeforeAsk(run), undefined, '用户要求了就能跑')
  const end = input({ task: solo, event: 'turn.beforeEnd' })
  assert.equal(coversBeforeEnd(end), undefined, '默认不拦收尾')
  assert.match(coversBeforeEnd(end, true)?.reason ?? '', /弹卡问用户要不要跑.*编译过了再调/)
  assert.equal(coversBeforeEnd(end, true), undefined, '只问一次')
})

test('子对话：评审没修完不让跑 GameTest、不问；评审修完 submit_merge 前问一次（用户 2026-12-05）', async () => {
  const find = (_: HookInput, files: string[]) => findCovers(root, scen, files)
  const child = (review: HookInput['review'], over: Partial<HookInput> = {}) => input({ review, ...over })
  const first = await coversAfterEdit(
    child('pending', {
      tool: { kind: 'edit', name: 'Edit', input: { file_path: 'Content/Script/ClinkGlasses/A.lua' } },
    }),
    find,
    true,
  )
  assert.match(first?.context ?? '', /子对话不默认跑 GameTest/)

  const run = (review: HookInput['review']) =>
    child(review, {
      event: 'tool.before',
      tool: {
        kind: 'any',
        name: 'mcp__ue__ue_gametest',
        input: { action: 'run', scenario: 'regression/cg/碰杯.json' },
      },
    })
  const denied = coversBeforeAsk(run('pending'), true)
  assert.equal(denied?.deny, true)
  assert.match(denied?.reason ?? '', /request_override/)
  assert.equal(reviewOf('t1'), 'pending', '记下评审进度给授权卡用')
  assert.equal(coversBeforeEnd(child('pending', { event: 'turn.beforeEnd' }), true), undefined, '评审没修完不问')

  const merge = (review: HookInput['review']) =>
    child(review, {
      event: 'tool.before',
      tool: { kind: 'panel', name: 'submit_merge', panel: 'submit_merge', input: {} },
    })
  assert.equal(coversBeforeAsk(merge('pending'), true), undefined, '评审没过由面板的评审门禁管')
  const ask = coversBeforeAsk(merge('settled'), true)
  assert.equal(ask?.deny, true)
  assert.match(ask?.reason ?? '', /评审已经做完.*弹卡问用户要不要跑/)
  assert.equal(coversBeforeAsk(merge('settled'), true), undefined, '只问一次')
  assert.equal(coversBeforeEnd(child('settled', { event: 'turn.beforeEnd' }), true), undefined, '问过了收尾不再拦')
  assert.equal(coversBeforeAsk(run('settled'), true), undefined, '评审修完可以跑（授权卡问用户）')
  assert.equal(reviewOf('t1'), 'settled')
})

test('默认不问：改到覆盖文件只让 Agent 在回复里提一句，收尾和 submit_merge 都不拦（用户 2026-12-09）', async () => {
  const find = (_: HookInput, files: string[]) => findCovers(root, scen, files)
  const first = await coversAfterEdit(
    input({ tool: { kind: 'edit', name: 'Edit', input: { file_path: 'Content/Script/ClinkGlasses/A.lua' } } }),
    find,
  )
  assert.match(first?.context ?? '', /不要跑、也不要调 ue_gametest action=run 去问/)
  assert.match(first?.context ?? '', /要在游戏里验证就说一声/)
  assert.equal(coversBeforeEnd(input({ review: 'settled', event: 'turn.beforeEnd' })), undefined)
  const merge = input({
    review: 'settled',
    event: 'tool.before',
    tool: { kind: 'panel', name: 'submit_merge', panel: 'submit_merge', input: {} },
  })
  assert.equal(coversBeforeAsk(merge), undefined)
})

test('按 tags 猜中的脚本不提醒也不问：只认 covers 写明的（用户 2026-12-09「和当前修改无关的测试脚本」）', async () => {
  const find = (_: HookInput, files: string[]) => findCovers(root, scen, files)
  const edit = input({ tool: { kind: 'edit', name: 'Edit', input: { file_path: 'Content/Script/Bag/BagUI.lua' } } })
  assert.equal(await coversAfterEdit(edit, find, true), undefined)
  assert.equal(coversBeforeEnd(input({ event: 'turn.beforeEnd' }), true), undefined)
})

test('子对话没有覆盖脚本：评审修完也不提醒跑', () => {
  const merge = input({
    review: 'settled',
    event: 'tool.before',
    tool: { kind: 'panel', name: 'submit_merge', panel: 'submit_merge', input: {} },
  })
  assert.equal(coversBeforeAsk(merge, true), undefined)
  assert.equal(coversBeforeEnd(input({ review: 'settled', event: 'turn.beforeEnd' }), true), undefined)
})

test('calledFns 认出调的函数名', () => {
  assert.deepEqual(calledFns('local a = M.GetX(1) if a then M:Open(a) end'), ['GetX', 'Open'])
})
