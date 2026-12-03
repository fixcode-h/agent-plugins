// 回归脚本覆盖：covers / tags 找脚本、改文件后提示、ue_lua 手搓提醒一次、没跑通过结束拦一次（碰杯 SHIPPING 宏对话复盘 V5/V7/V8）
// 用法：node --test ue/server/uekit/gt-covers/covers.test.ts
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { before, beforeEach, test } from 'node:test'
import type { HookInput, PluginServerContext } from '../../../../sdk/server.ts'
import { setCtx } from '../../util.ts'
import { clearCoversCache, findCovers } from './find.ts'
import { calledFns, coversAfterEdit, coversBeforeEnd, coversBeforeLua } from './hooks.ts'
import { notePass, resetCoversState } from './state.ts'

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
  const first = await coversAfterEdit(edit, find)
  assert.match(first?.context ?? '', /scenario=regression\/cg\/碰杯\.json/)
  assert.equal(await coversAfterEdit(edit, find), undefined, '同一份脚本不重复提示')

  const lua = (code: string) =>
    input({ event: 'tool.before', tool: { kind: 'any', name: 'mcp__ue__ue_lua', input: { action: 'exec', code } } })
  assert.equal(coversBeforeLua(lua('return Clink:GetState()')), undefined, '只读不拦')
  assert.equal(coversBeforeLua(lua('Clink:StartClink(1)'))?.deny, true)
  assert.equal(coversBeforeLua(lua('Clink:StartClink(1)')), undefined, '只提醒一次')

  const end = input({ event: 'turn.beforeEnd' })
  notePass('p1', 'regression/cg/碰杯.json', false)
  assert.equal(coversBeforeEnd(end)?.block, true)
  assert.equal(coversBeforeEnd(end), undefined, '只拦一次')

  // 又改了一次：重新要求跑；跑通过后不拦
  await coversAfterEdit(edit, find)
  notePass('p1', 'regression/cg/碰杯.json', true)
  assert.equal(coversBeforeEnd(end), undefined)
})

test('父对话：改到覆盖文件提醒交给子对话跑，不拦收尾', async () => {
  const find = (_: HookInput, files: string[]) => findCovers(root, scen, files)
  const parent = { id: 'c1', title: '', parent: true }
  const edit = input({
    task: parent,
    tool: { kind: 'edit', name: 'Edit', input: { file_path: 'Content/Script/ClinkGlasses/A.lua' } },
  })
  const first = await coversAfterEdit(edit, find)
  assert.match(first?.context ?? '', /你是父对话，不在这里跑 GameTest：交给子对话跑/)
  assert.equal(coversBeforeEnd(input({ task: parent, event: 'turn.beforeEnd' })), undefined)
})

test('calledFns 认出调的函数名', () => {
  assert.deepEqual(calledFns('local a = M.GetX(1) if a then M:Open(a) end'), ['GetX', 'Open'])
})
