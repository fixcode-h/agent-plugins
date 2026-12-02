// 写法建议（checks/style/）：Agent 写的「一项一个节点」的脚本能被逐条指出来，写紧凑的脚本不报。
// 用法：node scripts/test.mjs ue server/uekit/gt-author/style.test.ts
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { style } from './checks/style/index.ts'
import { makeEnv, runChecks } from './validate.ts'

const T = '项目.CgApi'

async function root() {
  const dir = await mkdtemp(path.join(tmpdir(), 'gt-style-'))
  const scen = path.join(dir, 'GameTest')
  await mkdir(path.join(scen, 'regression', 'cg'), { recursive: true })
  // 项目默认测试地图：别的用例不测「没关联测试地图」（下面单测它）
  await writeFile(path.join(scen, '_settings.json'), JSON.stringify({ pie: { map: '/Game/Test/T' } }))
  await writeFile(
    path.join(scen, '_api.json'),
    JSON.stringify({
      lua: {
        items: [
          { name: `${T}.Count`, readOnly: true },
          { name: `${T}.State`, readOnly: true },
          { name: `${T}.Spawn`, readOnly: false },
        ],
      },
    }),
  )
  return scen
}

const prep = [
  { id: 'p1', action: 'api', api: `${T}.Spawn`, args: { id: 1 } },
  { id: 'p2', action: 'wait', until: 'cond', cond: { api: `${T}.State`, equals: 1 }, timeoutMs: 5000 },
  { id: 'p3', action: 'key', key: 'E' },
  { id: 'p4', action: 'click', target: { obj: 'dlg', part: 'BtnAccept' } },
]

async function warn(scen: string, doc: Record<string, unknown>, self = '') {
  const env = makeEnv(doc, self, scen, path.join(scen, '..', 'Script'))
  const r = await runChecks([style], env)
  assert.equal(r.errors.length, 0)
  return r.warnings.map((w) => `${w.code}${'id' in w && w.id ? `@${w.id}` : ''}`).sort()
}

test('一项一个节点的写法逐条报出来', async () => {
  const scen = await root()
  const doc = {
    kind: 'gametest-scenario',
    schemaVersion: 5,
    steps: [
      { id: 's1', action: 'wait', until: 'seconds', seconds: 3 },
      { id: 's2', action: 'api', api: `${T}.Count`, args: { name: 'A' }, saveAs: 'n' },
      { id: 's3', action: 'assert', expr: '$n == 1' },
      { id: 's4', action: 'api', api: `${T}.Count`, args: { name: 'B' }, expect: { equals: 1 } },
      { id: 's5', action: 'api', api: `${T}.State`, expect: { equals: 4 } },
      { id: 's6', action: 'assert', expr: `${T}.Count('C') == 0` },
      { id: 's7', action: 'api', api: 'Gm.Lua', args: { code: 'require("x")' } },
      { id: 's8', action: 'loop', until: { api: `${T}.State`, equals: 1 }, do: [{ action: 'key', key: 'E' }] },
    ],
  }
  assert.deepEqual(await warn(scen, doc), [
    'style_assert_run@s3',
    'style_fixed_wait@s1',
    'style_inline_lua@s7',
    'style_loop_no_max@s8',
    // 开头 7 步都在准备和检查（还加载了接口）、没开始操作
    'style_precheck_in_steps@s1',
    'style_save_then_assert@s2',
  ])
})

test('写紧凑的脚本不报', async () => {
  const scen = await root()
  const doc = {
    kind: 'gametest-scenario',
    schemaVersion: 5,
    steps: [
      { id: 's1', action: 'wait', until: 'cond', cond: { api: `${T}.State`, equals: 4 }, timeoutMs: 5000 },
      {
        id: 's2',
        action: 'assert',
        cond: {
          all: [
            { api: `${T}.Count`, args: { name: 'A' }, equals: 1 },
            { api: `${T}.State`, equals: 4 },
          ],
        },
      },
      // 存下来后面还要用的变量不算
      { id: 's3', action: 'api', api: `${T}.Count`, args: { name: 'A' }, saveAs: 'n0' },
      { id: 's4', action: 'assert', expr: '$n0 >= 0' },
      { id: 's5', action: 'key', key: 'E' },
      { id: 's6', action: 'assert', expr: `${T}.Count('A') > $n0` },
      { id: 's7', action: 'loop', until: { api: `${T}.State`, equals: 1 }, max: 30, do: [{ action: 'key', key: 'E' }] },
      // 改状态的接口带 expect 不算检查
      { id: 's8', action: 'api', api: `${T}.Spawn`, expect: { equals: true } },
      { id: 's9', action: 'api', api: `${T}.Spawn`, expect: { equals: true } },
      { id: 's10', action: 'api', api: `${T}.Spawn`, expect: { equals: true } },
    ],
  }
  assert.deepEqual(await warn(scen, doc), [])
})

test('录制段里的固定等待不报', async () => {
  const scen = await root()
  const doc = {
    kind: 'gametest-scenario',
    schemaVersion: 5,
    steps: [
      { id: 'g1', action: 'group', recorded: true, do: [{ id: 'w1', action: 'wait', until: 'seconds', seconds: 1 }] },
    ],
  }
  assert.deepEqual(await warn(scen, doc), [])
})

test('和同目录脚本开头重复、长脚本不分段', async () => {
  const scen = await root()
  await writeFile(
    path.join(scen, 'regression', 'cg', '超时.json'),
    JSON.stringify({ kind: 'gametest-scenario', schemaVersion: 5, steps: [...prep, { action: 'key', key: 'Q' }] }),
  )
  const tail = Array.from({ length: 13 }, (_, i) => ({ id: `t${i}`, action: 'key', key: 'E' }))
  // id、title、note 不同也算同一步
  const mine = prep.map((s) => ({ ...s, id: `${s.id}x`, title: '准备' }))
  const doc = { kind: 'gametest-scenario', schemaVersion: 5, covers: ['**/cg/**'], steps: [...mine, ...tail] }
  assert.deepEqual(await warn(scen, doc, 'regression/cg/正常.json'), ['style_dup_prefix', 'style_flat_long'])
  // 准备段提成子脚本后两条都不报
  const tidy = {
    kind: 'gametest-scenario',
    schemaVersion: 5,
    covers: ['**/cg/**'],
    steps: [{ id: 'c1', action: 'call', script: 'common/进玩法' }, ...tail],
  }
  assert.deepEqual(await warn(scen, tidy, 'regression/cg/正常.json'), [])
})

test('和公共库一样的一段提示改成 call', async () => {
  const scen = await root()
  await mkdir(path.join(scen, 'common', '地图'), { recursive: true })
  const enter = [
    {
      action: 'wait',
      until: 'cond',
      cond: { obj: { class: 'WBP_Loading' }, prop: '@:onScreen', op: 'is', value: true },
    },
    {
      action: 'wait',
      until: 'cond',
      cond: { obj: { class: 'WBP_Loading' }, prop: '@:onScreen', op: 'is', value: false },
    },
  ]
  await writeFile(
    path.join(scen, 'common', '地图', '等加载完.json'),
    JSON.stringify({ kind: 'gametest-scenario', schemaVersion: 5, title: '等加载完', steps: enter }),
  )
  const doc = {
    kind: 'gametest-scenario',
    schemaVersion: 5,
    covers: ['**/x/**'],
    steps: [
      { id: 'a', action: 'key', key: 'M' },
      ...enter.map((s, i) => ({ ...s, id: `w${i}` })),
      { id: 'b', action: 'key', key: 'E' },
    ],
  }
  assert.deepEqual(await warn(scen, doc, 'regression/x.json'), ['style_library_match@w0'])
  const { gtLibrary } = await import('./library.ts')
  const lib = await gtLibrary(scen, {})
  assert.equal(lib.total, 1)
  assert.equal(lib.items[0].script, 'common/地图/等加载完')
  assert.equal(lib.items[0].folder, '地图')
})

test('准备和前置检查写在开始段开头、收拾现场写在末尾：提示挪到预备 / 结束', async () => {
  const scen = await root()
  const doc = {
    schemaVersion: 5,
    steps: [
      { id: 's1', action: 'wait', until: 'pie', timeoutMs: 30000 },
      { id: 's2', action: 'api', api: `${T}.Count`, expect: { equals: 1 } },
      { id: 's3', action: 'key', key: 'E' },
      { id: 's4', action: 'api', api: `${T}.Spawn`, title: '退出玩法' },
    ],
  }
  const w = await warn(scen, doc)
  assert.ok(w.includes('style_precheck_in_steps@s1'), w.join(','))
  assert.ok(w.includes('style_cleanup_in_steps@s4'), w.join(','))
  // 已经分好三段的不报
  const ok = await warn(scen, {
    schemaVersion: 5,
    setup: doc.steps.slice(0, 2),
    steps: [doc.steps[2]],
    teardown: [doc.steps[3]],
  })
  assert.ok(!ok.some((x) => x.startsWith('style_precheck') || x.startsWith('style_cleanup')), ok.join(','))
})

test('被 call 的公共库末尾 return 前的步骤不报「收拾现场」（O15）', async () => {
  const scen = await root()
  const w = await warn(
    scen,
    {
      schemaVersion: 5,
      steps: [
        { id: 's1', action: 'key', key: 'E' },
        { id: 's2', action: 'api', api: `${T}.Spawn`, title: '恢复原状', saveAs: 'n' },
        { id: 's3', action: 'return', title: '返回恢复后的数量' },
      ],
    },
    'common/恢复.json',
  )
  assert.ok(!w.some((x) => x.startsWith('style_cleanup')), w.join(','))
})

test('lua 节点的 code 写字符串数组也认（O13）', async () => {
  const scen = await root()
  const w = await warn(scen, {
    schemaVersion: 5,
    steps: [{ id: 's1', action: 'lua', code: ['local Ui = GetUi()', 'Ui:OnConfirmClick()'] }],
  })
  assert.ok(w.includes('style_bypass_ui@s1'), w.join(','))
})

test('开始段用代码调界面回调要提示，预备段里不报', async () => {
  const scen = await root()
  const doc = {
    kind: 'gametest-scenario',
    schemaVersion: 5,
    setup: [{ id: 'l0', action: 'lua', code: 'Mgr:OnPlayerChoose(1)' }],
    steps: [
      { id: 'l1', action: 'lua', code: 'local m = require("Game.Cheers")\nm.Inst:OnPlayerChoose(2)' },
      { id: 'f1', action: 'obj.call', obj: 'dlg', function: 'OnBtnOkClicked', args: {} },
      { id: 'f2', action: 'obj.call', obj: 'dlg', function: 'GetCount', args: {} },
    ],
  }
  const got = (await warn(scen, doc)).filter((x) => x.startsWith('style_bypass_ui'))
  assert.deepEqual(got, ['style_bypass_ui@f1', 'style_bypass_ui@l1'])
})

test('写简洁：循环轮询读值、长 Lua 节点、长说明、回归脚本没写 covers（碰杯复盘 2026-12-01）', async () => {
  const scen = await root()
  const lua = Array.from({ length: 12 }, (_, i) => `local a${i} = ${i}`)
  const doc = {
    kind: 'gametest-scenario',
    schemaVersion: 5,
    steps: [
      {
        id: 'p_obj',
        action: 'loop',
        until: { value: '$objId', gte: 1 },
        max: 180,
        do: [{ id: 'p_obj_a', action: 'lua', code: 'return 1', saveAs: 'objId' }],
      },
      { id: 'l1', action: 'lua', code: lua },
      { id: 'n1', action: 'key', key: 'E', note: '长'.repeat(121) },
    ],
  }
  assert.deepEqual(await warn(scen, doc, 'regression/cg/碰杯.json'), [
    'style_loop_poll@p_obj',
    'style_lua_long@l1',
    'style_no_covers',
    'style_note_long@n1',
  ])
  // 等值写成一步 wait、循环里有操作、短 Lua、写了 covers：都不报
  const ok = {
    kind: 'gametest-scenario',
    schemaVersion: 5,
    covers: ['**/SM_BW_ClinkGlasses/**'],
    steps: [
      { id: 'w', action: 'wait', until: 'cond', cond: { value: '$objId', gte: 1 }, timeoutMs: 30000 },
      { id: 'k', action: 'loop', until: { value: '$x', gte: 1 }, max: 5, do: [{ action: 'key', key: 'E' }] },
      { id: 'l2', action: 'lua', code: 'return 1' },
    ],
  }
  assert.deepEqual(await warn(scen, ok, 'regression/cg/碰杯.json'), [])
})

test('没关联测试地图：自动管游戏的脚本报，写了 pie.map / 参数 map / 公共库 / 手动管游戏的不报', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'gt-map-'))
  const scen = path.join(dir, 'GameTest')
  await mkdir(scen, { recursive: true })
  const steps = [{ id: 's1', action: 'key', key: 'F' }]
  assert.deepEqual(await warn(scen, { steps }, 'a.json'), ['style_no_test_map'])
  assert.deepEqual(await warn(scen, { pie: { map: '/Game/T' }, steps }, 'a.json'), [])
  assert.deepEqual(await warn(scen, { params: { map: { default: 'T' } }, steps }, 'a.json'), [])
  assert.deepEqual(await warn(scen, { steps }, 'common/地图/进图.json'), [])
  assert.deepEqual(await warn(scen, { pie: 'manual', steps }, 'a.json'), [])
  // 临时脚本（没有文件）不报
  assert.deepEqual(await warn(scen, { steps }), [])
  // 项目运行配置给了默认地图也不报
  await writeFile(path.join(scen, '_settings.json'), JSON.stringify({ pie: { map: '/Game/T' } }))
  assert.deepEqual(await warn(scen, { steps }, 'a.json'), [])
})
