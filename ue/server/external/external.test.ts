// 面板外的 Agent（面板 ADR 0114）：每个动作归哪一行、演练降档、第二道确认、对外说明、认项目、两个编辑器。
// 用法（在仓库根）：node scripts/test.mjs ue server/external/external.test.ts
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { after, test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import type { McpTool, PluginConfirm, PluginRun, PluginServerContext } from '../../../sdk/server.ts'
import { captureList } from '../captures.ts'
import { GRANT_PERMS } from '../confirm-grants.ts'
import { liveCards, pickOne } from '../instances.ts'
import { runOp, type OpCtx } from '../ops.ts'
import { markCapture, startCapture } from '../perf.ts'
import { cleanupFakes, fakeProcess, fakeProject, fakeUe, userCtx } from '../test-kit/fake-ue.ts'
import { ueToolDefs } from '../tools.ts'
import { c, setCtx } from '../util.ts'
import { EXTERNAL, withExternal } from './decl.ts'
import { listedActions, opPerm, uePerm } from './perms.ts'
import { externalProject } from './project.ts'
import { SWAPS, UE_EXTERNAL_HINT } from './text.ts'

after(cleanupFakes)

type Def = Pick<McpTool, 'name' | 'description' | 'guide' | 'inputSchema' | 'external'>
const defs = async () => {
  await fakeProject()
  return withExternal(ueToolDefs() as unknown as Def[]).filter((x) => x.external)
}
const actionsOf = (x: Def) =>
  (x.inputSchema as { properties?: { action?: { enum?: string[] } } }).properties?.action?.enum ?? []

const manifest = JSON.parse(await readFile(path.join(import.meta.dirname, '..', '..', 'plugin.json'), 'utf8')) as {
  mount: { perms: { id: string }[]; tools: { id: string; tools: string[] }[] }
}
const ROWS = new Set(manifest.mount.perms.map((r) => r.id))

test('每个工具的每个动作都写了归哪一行：漏了会悄悄按先问，新加的动作要在 perms.ts 登记', async () => {
  const tools = await defs()
  assert.deepEqual(
    tools.map((x) => x.name).sort(),
    manifest.mount.tools.flatMap((g) => g.tools).sort(),
    '清单里各组的工具和 decl.ts 声明的要一致',
  )
  for (const x of tools) {
    const listed = listedActions(x.name)
    assert.ok(listed, `${x.name} 没登记`)
    const missing = listed.length ? actionsOf(x).filter((a) => !listed.includes(a)) : []
    assert.deepEqual(missing, [], `${x.name} 有动作没登记`)
    for (const action of ['', ...actionsOf(x)])
      for (const row of [uePerm(x.name, { action })].flat()) assert.ok(ROWS.has(row), `清单里没有 ${row} 这一行`)
  }
  assert.equal(uePerm('ue_asset', { action: 'brandNew' }), 'exec')
  assert.equal(uePerm('ue_new_tool', {}), 'exec')
  // 原型上的名字不能当成登记过的
  assert.equal(uePerm('ue_asset', { action: 'constructor' }), 'exec')
})

test('dryRun:true 只让真的认演练的动作降成只读，别的带着它照样真做', async () => {
  const DRY = new Set([
    'ue_set',
    ...['create', 'duplicate', 'rename', 'delete', 'import', 'reimport', 'set', 'add', 'remove'].map(
      (a) => `ue_asset ${a}`,
    ),
    'ue_blueprint edit',
    'ue_gm save',
    'ue_forge import',
  ])
  for (const x of await defs())
    for (const action of actionsOf(x).length ? actionsOf(x) : [undefined]) {
      const args = action ? { action } : {}
      const key = [x.name, action].filter(Boolean).join(' ')
      const plain = uePerm(x.name, args)
      assert.deepEqual(uePerm(x.name, { ...args, dryRun: true }), DRY.has(key) ? 'read' : plain, key)
      // 'false'、1 这些值工具里有的当真有的当假：不降档
      assert.deepEqual(uePerm(x.name, { ...args, dryRun: 'true' }), plain, key)
      if (DRY.has(key)) assert.notEqual(plain, 'read', key)
    }
})

test('按参数看才分得清的：命令内容、批量写法、没写 action、同时写了几种', () => {
  const cases: [string, Record<string, unknown>, string | string[]][] = [
    // 列函数时带着批量参数，工具里照样会真的调
    ['ue_call', { action: 'list', paths: ['/Game/A'], function: 'X' }, 'python'],
    ['ue_call', { action: 'list', retry: 'uelink-1' }, 'python'],
    ['ue_call', { class: '/Script/EditorScriptingUtilities.EditorAssetLibrary', function: 'DeleteAsset' }, 'python'],
    ['ue_call', { path: '/Game/L.L:PersistentLevel.A', function: 'Jump' }, 'call'],
    ['ue_call', { path: '/x', function: 'ExecuteConsoleCommand', args: { Command: 'quit' } }, 'exec'],
    ['ue_call', { path: '/x', function: 'ExecuteConsoleCommand', args: { Command: 'py import os' } }, 'python'],
    // 换个写法调函数库：拿类的默认对象、编辑器子系统的对象、Lua 里的 UE.<类>
    [
      'ue_call',
      { path: '/Script/PythonScriptPlugin.Default__PythonScriptLibrary', function: 'ExecutePythonCommand' },
      'python',
    ],
    ['ue_call', { path: '/script/Engine.default__KismetSystemLibrary', function: 'LaunchURL' }, 'python'],
    ['ue_call', { path: '/Engine/Transient.X:EditorAssetSubsystem_0', function: 'DeleteAsset' }, 'destroy'],
    ['ue_lua', { action: 'call', lua: 'UE.UPythonScriptLibrary.ExecutePythonCommand', args: ['x'] }, 'python'],
    ['ue_lua', { action: 'call', lua: 'UE.UEditorAssetLibrary["DeleteAsset"]' }, 'destroy'],
    ['ue_gm', { action: 'call', def: { obj: 'Lib', function: 'ExecutePythonCommandEx' } }, 'python'],
    ['ue_call', {}, 'read'],
    ['ue_get', { retry: 'uelink-1' }, 'read'],
    ['ue_console', { command: 'stat fps' }, 'exec'],
    ['ue_console', { action: 'run', command: ' PY "x.py"' }, 'python'],
    // 「执行控制台命令」设成直接做时，在控制台里跑测试也要先问
    ['ue_console', { command: 'GameTest.Step click BtnBuy' }, ['gametest', 'exec']],
    ['ue_gm', { action: 'run', name: 'Automation', args: ['RunTests', 'Bag'] }, ['gametest', 'exec']],
    ['ue_console', { name: 'r.VSync', value: 0 }, 'write'],
    ['ue_console', {}, 'call'],
    ['ue_log', {}, 'read'],
    ['ue_log', { action: 'clear' }, 'destroy'],
    ['ue_lua', { code: 'return 1' }, 'exec'],
    ['ue_lua', { snippet: 'dump' }, 'call'],
    ['ue_lua', { snippet: 'dump', code: 'return 1' }, 'exec'],
    ['ue_lua', { action: 'call', lua: 'Bag.AddItem' }, 'call'],
    ['ue_lua', { action: 'call', lua: 'os.execute', args: ['rm'] }, 'exec'],
    ['ue_lua', { action: 'call', lua: '_G.os.execute' }, 'exec'],
    ['ue_lua', { action: 'call', lua: 'SaveSystem.load' }, 'call'],
    ['ue_gm', { action: 'run', name: 'py', args: 'import unreal' }, 'python'],
    ['ue_gm', { action: 'call', def: { obj: '@player', props: ['HP'] } }, 'call'],
    ['ue_gm', { action: 'call', def: { obj: '@player', prop: 'HP', value: 1 } }, 'write'],
    ['ue_gm', { action: 'remove', name: 'x' }, 'exec'],
    ['ue_asset', { action: 'delete', path: '/Game/A' }, 'destroy'],
    ['ue_asset', { action: 'delete', job: 'uelink-1' }, 'read'],
    ['ue_save', { job: 'uelink-1' }, 'write'],
    ['ue_undo', {}, 'read'],
    ['ue_undo', { id: 'h1' }, 'write'],
    ['ue_editor', { action: 'open_map', path: '/Game/M', unsaved: 'save' }, ['play', 'write']],
    ['ue_python', { code: 'print(1)', dryRun: true }, 'python'],
    // 跑脚本、点一下只归「跑 GameTest」；临时步骤里写着命令、代码的，不能绕过那几行
    ['ue_gametest', { action: 'run', scenario: 'a.json' }, ['gametest']],
    ['ue_gametest', { action: 'step', step: { action: 'click', target: 'BtnBuy' } }, ['gametest']],
    ['ue_gametest', { action: 'step', step: { action: 'console', command: 'stat fps' } }, ['gametest', 'exec']],
    [
      'ue_gametest',
      {
        action: 'run',
        steps: [
          { action: 'if', then: [{ action: 'lua', code: 'x()' }], else: [{ action: 'console', command: 'py a' }] },
        ],
      },
      ['gametest', 'python', 'exec'],
    ],
    ['ue_gametest', { action: 'step', step: { action: 'obj.call', obj: { lua: '@luaG.os' } } }, ['gametest', 'exec']],
    [
      'ue_gametest',
      { action: 'step', step: { action: 'obj.call', function: 'EditorAssetLibrary.DeleteAsset' } },
      ['gametest', 'python'],
    ],
    ['ue_gametest', { action: 'validate', scenario: 'a.json' }, 'read'],
    ['ue_gametest', { action: 'validate', scenario: 'a.json', fix: true }, 'write'],
    ['ue_gametest', { action: 'stop' }, 'read'],
    ['ue_perf', { action: 'record', steps: [{ mark: 'a' }, { wait: 3 }] }, ['play']],
    ['ue_perf', { action: 'record', steps: [{ console: 'py x' }, { gm: 'Open' }] }, ['play', 'python', 'exec']],
    ['ue_capture', { action: 'delete', id: 'x' }, 'destroy'],
    ['ue_capture', { action: 'export', id: 'x' }, 'write'],
    ['ue_forge', { action: 'describe', config: 'a.json', section: 'root' }, 'read'],
    ['ue_forge', { action: 'describe', config: 'a.json', section: 'root', text: '"root": {}' }, 'write'],
  ]
  for (const [tool, args, want] of cases) assert.deepEqual(uePerm(tool, args), want, `${tool} ${JSON.stringify(args)}`)
})

test('第二道：真发给 UE 之前按操作再问一次，内部命令、面板对话不问', async () => {
  const p = await fakeProject()
  const ue = await fakeUe(p, { reply: (op) => (op === 'info' ? { ok: true, ops: [], worlds: [] } : { ok: true }) })
  const seen: PluginConfirm[] = []
  const answer = { allow: false, message: '用户没有回应' }
  const agent = (extra: Partial<OpCtx> = {}): OpCtx => ({
    project: p,
    actor: { kind: 'agent', taskId: 's1' } as OpCtx['actor'],
    confirm: async (r) => (seen.push(r), answer),
    origin: { kind: 'external', cli: 'codex', cliName: 'Codex' },
    ...extra,
  })
  // 没同意：原样是面板给的那句（弹不出来、没人点、拒绝是三回事），也没发给 UE
  await assert.rejects(runOp(agent(), 'console', { command: 'stat fps' }), /^\w*Error: 用户没有回应$/)
  assert.deepEqual([seen.at(-1)?.perm, seen.at(-1)?.detail?.split('\n')[0]], ['exec', 'stat fps'])
  await assert.rejects(runOp(agent(), 'console', { command: 'py import os' }))
  assert.equal(seen.at(-1)?.perm, 'python')
  await assert.rejects(runOp(agent(), 'asset.delete', { path: '/Game/A' }))
  assert.equal(seen.at(-1)?.perm, 'destroy')
  assert.equal(ue.calls.length, 0)
  const n = seen.length
  await runOp(agent({ internalConsole: true }), 'console', { command: 'stat fps' })
  await runOp(agent({ origin: undefined }), 'console', { command: 'stat fps' })
  assert.equal(seen.length, n)
  assert.equal(opPerm('asset.delete', { path: '/Game/A', dryRun: true }), undefined)
  // 自定义 GM、宏里的一步：参数上只看得到 GM 的名字
  const step = (fn: string) => opPerm('gt.step', { step: { action: 'obj.call', function: fn }, objects: {} })
  assert.deepEqual(['ExecutePythonCommand', 'DeleteAsset', 'AddItem'].map(step), ['python', 'destroy', undefined])
  const cdo = { path: '/Script/PythonScriptPlugin.Default__PythonScriptLibrary' }
  const run = (steps: unknown, objects = {}) => opPerm('gt.run', { steps, objects })
  assert.equal(run([{ action: 'group', steps: [{ action: 'obj.call', obj: cdo, function: 'Run' }] }]), 'python')
  assert.equal(run([{ action: 'obj.call', obj: '@lib', function: 'Run' }], { lib: cdo }), 'python')
  assert.deepEqual(uePerm('ue_gametest', { action: 'run', steps: [{ action: 'obj.call', function: 'DeleteAsset' }] }), [
    'gametest',
    'destroy',
  ])
  assert.equal(opPerm('get', { path: '/x', prop: 'y' }), undefined)
})

test('只有「跑不跑这条命令」带命令原文：别的确认开头窗口里写着同一个资源也要单独问', async () => {
  const p = await fakeProject()
  const ue = await fakeUe(p, {
    reply: (op) =>
      op === 'info'
        ? { ok: true, ops: [], worlds: [] }
        : op === 'asset.dirty'
          ? { ok: true, items: [{ package: '/Game/A', othersEdited: true }] }
          : { ok: true },
  })
  const seen: PluginConfirm[] = []
  const agent: OpCtx = {
    project: { ...p, perms: { ...p.perms, struct: 'allow' } },
    actor: { kind: 'agent', taskId: 's1' } as OpCtx['actor'],
    confirm: async (r) => (seen.push(r), { allow: !!r.perm, message: '用户没有同意' }),
    origin: { kind: 'external', cli: 'codex', cliName: 'Codex' },
  }
  await assert.rejects(runOp(agent, 'console', { command: 'stat fps | quit' }))
  assert.deepEqual([seen.at(-1)?.perm, seen.at(-1)?.command], [undefined, 'stat fps | quit'])
  // 删的资源里有用户手动改了没保存的
  await assert.rejects(runOp(agent, 'asset.delete', { path: '/Game/A' }))
  const last = seen.at(-1)!
  assert.match(last.detail ?? '', /^\/Game\/A\n/)
  assert.deepEqual([last.perm, last.command], [undefined, undefined])
  assert.ok(!ue.calls.some((x) => x.op === 'asset.delete' || x.op === 'console'))
})

test('性能抓取自己发的命令不当成 Agent 要执行命令：不多问，到时间自动停得下来', async () => {
  const p = await fakeProject()
  const csv = path.join(p.root, 'Saved', 'Profiling', 'CSV')
  await mkdir(csv, { recursive: true })
  const sent: string[] = []
  await fakeUe(p, {
    reply: (op, args) => {
      if (op !== 'console') return { ok: true, ops: [], worlds: [] }
      sent.push(String(args.command))
      if (args.command === 'CsvProfile Stop') writeFileSync(path.join(csv, 'Profile(1).csv'), 'EVENTS,FrameTime\n,16')
      return { ok: true, output: [] }
    },
  })
  const ctx: OpCtx = {
    project: p,
    actor: { kind: 'agent', taskId: 's1' } as OpCtx['actor'],
    confirm: async (r) => assert.fail(`不该问：${r.title}`),
    origin: { kind: 'external', cli: 'codex', cliName: 'Codex' },
  }
  await startCapture(ctx, { kind: 'csv', seconds: 1, label: 'boss' })
  // 竖线后面的会被控制台当成另一条命令
  await markCapture(ctx, 'a|quit')
  // 名字是停完、认出文件以后才记上的：等到它，收尾删目录时就没有还在写的
  const saved = async () => (await captureList(p)).items.some((x) => x.label === 'boss')
  for (let i = 0; i < 80 && !(await saved()); i++) await sleep(100)
  assert.deepEqual(sent, ['CsvProfile Start', 'CsvEvent a_quit', 'CsvProfile Stop'])
})

test('确认卡归的权限行都在清单里', () => {
  for (const [grant, g] of Object.entries(GRANT_PERMS)) if (g.perm) assert.ok(ROWS.has(g.perm), `${grant} → ${g.perm}`)
  // 收不回的、动别人东西的总是单独问，不能归进会被设成直接做的行
  for (const k of ['discard', 'save-others', 'map-discard', 'readonly:delete'] as const)
    assert.equal(GRANT_PERMS[k].perm, undefined)
})

test('对外说明里没有面板对话的用语，也不让用那边没有的工具', async () => {
  const BAD = /本对话|这个对话|子对话|父对话|request_build|run_background|ue_vs_|授权卡|more_tools|评审|createtool/
  const check = (where: string, s: string) => {
    assert.doesNotMatch(s, BAD, where)
    const unknown = [...s.matchAll(/\bue_[a-z]+/g)].map((m) => m[0]).filter((n) => !Object.hasOwn(EXTERNAL, n))
    assert.deepEqual(unknown, [], `${where} 提到了不对外的工具`)
  }
  const raw = new Map((ueToolDefs() as unknown as Def[]).map((x) => [x.name, JSON.stringify([x.description, x.guide])]))
  for (const x of await defs()) {
    check(x.name, x.external!.description!)
    assert.ok(x.external!.guide?.useWhen, `${x.name} 缺 useWhen`)
    for (const [k, v] of Object.entries(x.external!.guide!)) if (typeof v === 'string') check(`${x.name}.${k}`, v)
    // 原文改了措辞，替换就悄悄不生效了
    for (const [from] of SWAPS[x.name] ?? [])
      assert.ok(raw.get(x.name)!.includes(JSON.stringify(from).slice(1, -1)), `${x.name} 的原文里找不到：${from}`)
  }
  check('hint', UE_EXTERNAL_HINT)
  // 用户的原则：没明确要求就不跑。那边常常只看得到说明的开头，这句要在最前面
  assert.match(
    (await defs()).find((x) => x.name === 'ue_gametest')!.external!.description!,
    /^只在用户明确要求在游戏里测试时才 run/,
  )
  assert.ok(UE_EXTERNAL_HINT.length <= 1200)
  // Codex 只留最前面两百多字
  for (const must of ['ue_status', 'ue_save', '不要直接改文件', 'UEToVS'])
    assert.ok(UE_EXTERNAL_HINT.slice(0, 250).includes(must), must)
})

test('认项目：面板认出来的、只在 UE 里登记的、好几个、没接入的、不相干的', async () => {
  const p = await fakeProject('a')
  const dir = path.join(c().dataDir, 'projects')
  await mkdir(dir, { recursive: true })
  const add = (id: string, name: string) =>
    writeFile(path.join(dir, `${id}.json`), JSON.stringify({ ...p, id, name, addedAt: id }))
  await add('a', 'GameA')
  await add('b', 'GameB')
  let on = true
  setCtx({ ...c(), projects: { ...c().projects, enabled: async () => on } } as unknown as PluginServerContext)
  const run = (r: Partial<PluginRun>) => externalProject({ cwd: path.dirname(p.root), ...r } as PluginRun)
  const skipOf = async (r: Partial<PluginRun>) => {
    const got = await run(r)
    assert.ok('skip' in got)
    return got
  }

  const known = await run({ projectId: 'b' })
  assert.equal('project' in known && known.project.name, 'GameB')

  const hit: PluginRun['pickRoot'] = (list) => ({ hit: list[0], how: 'inside' })
  const own = await run({ pickRoot: hit })
  assert.equal('project' in own && own.project.name, 'GameA')
  // 从 UE 自己的项目表里挑的，面板没查过它开没开
  on = false
  const off = await skipOf({ pickRoot: hit })
  assert.ok(off.list && /GameA.*没有打开 UE 插件/.test(off.skip), off.skip)

  const many: PluginRun['pickRoot'] = (list) => ({ many: [...list] })
  const two = await skipOf({ pickRoot: many })
  assert.ok(two.list && /2 个.*GameA、GameB.*project=/.test(two.skip), two.skip)
  assert.match((await skipOf({ pickRoot: many, project: 'GameX' })).skip, /没有叫「GameX」/)

  // 不相干的目录不列工具；目录里有 .uproject 但没接入的要说出来
  const none: PluginRun['pickRoot'] = () => ({ none: true })
  const away = await skipOf({ pickRoot: none })
  assert.ok(!away.list, away.skip)
  await writeFile(p.uproject, '{}')
  for (const cwd of [path.dirname(p.root), path.join(p.root, 'Content')]) {
    const near = await skipOf({ pickRoot: none, cwd })
    assert.ok(near.list && /还没接入/.test(near.skip), near.skip)
  }
})

test('开着两个编辑器：Agent 没点名时列出来让它选，网页上照旧取第一个', async () => {
  const p = await fakeProject()
  const world = (map: string, type = 'Editor') => ({ ok: true, ops: [], worlds: [{ type, map }] })
  const other = fakeProcess()
  const a = await fakeUe(p, { reply: (op) => (op === 'info' ? world('L_Main') : { ok: true }) })
  const b = await fakeUe(p, { pid: other.pid, reply: (op) => (op === 'info' ? world('L_Test') : { ok: true }) })
  const agent: OpCtx = { project: p, actor: { kind: 'agent', taskId: 's1' } as OpCtx['actor'] }
  const err = await runOp(agent, 'get', { path: '/x', prop: 'y' }).then(
    () => '',
    (e: Error) => e.message,
  )
  assert.match(err, /开着 2 个编辑器/)
  for (const [ue, map] of [
    [a, 'L_Main'],
    [b, 'L_Test'],
  ] as const)
    assert.ok(err.includes(`${ue.card.pid}（地图 ${map}`), err)
  assert.match(err, /target=\{instance: \d+\}/)
  assert.equal(a.calls.length + b.calls.length, 0)
  // 写「编辑器」等于没点名；写了进程号就发给它
  await assert.rejects(
    runOp({ ...agent, target: { instance: 'editor' } }, 'get', { path: '/x', prop: 'y' }),
    /2 个编辑器/,
  )
  await runOp({ ...agent, target: { instance: other.pid } }, 'get', { path: '/x', prop: 'y' })
  assert.deepEqual([a.calls.length, b.calls.length], [0, 1])
  await runOp(userCtx(p), 'get', { path: '/x', prop: 'y' })
  assert.equal(a.calls.length + b.calls.length, 2)
  assert.ok(await pickOne(await liveCards(p.root), undefined, { strict: false }))
})
