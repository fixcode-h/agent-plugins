// 协调器只直接带状态和 GameTest，其余工具收进面板的 more_tools（coordinator.ts）；别的对话、旧面板一个不少
// 用法：npm test -- ue ue/server/coordinator.test.ts
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { after, before, test } from 'node:test'
import type {
  McpCallContext,
  McpTool,
  PluginConfig,
  PluginRun,
  PluginRunTools,
  PluginServerContext,
  ServerPlugin,
} from '../../sdk/server.ts'
import { COORDINATOR_HINT, COORDINATOR_TOOLS } from './coordinator.ts'
import activate from './index.ts'
import { saveProject } from './registry.ts'
import type { UeProject } from './types.ts'
import { PARENT_DENY_TEXT, PARENT_HINT } from './uekit/gt-parent.ts'

let base = ''
let plugin: ServerPlugin
let config: PluginConfig = {}

before(async () => {
  base = await mkdtemp(path.join(tmpdir(), 'ue-coord-'))
  const root = path.join(base, 'Game')
  // 两个扩展都装上：GameTest 是协调器直接带的，没装时本来就不挂
  for (const name of ['UELink', 'AssetForge', 'GameTest']) {
    await mkdir(path.join(root, 'Plugins', name), { recursive: true })
    await writeFile(path.join(root, 'Plugins', name, `${name}.uplugin`), '{"VersionName":"9.0.0"}')
  }
  plugin = (await activate({
    id: 'ue',
    version: '0',
    previousVersion: '',
    dir: '.',
    dataDir: path.join(base, 'data'),
    config: () => config,
    log: { info: () => undefined, warn: () => undefined },
    t: (zh: string) => zh,
    projects: { enable: async () => undefined },
    pages: { open: () => false, push: () => 0, onClose: () => () => undefined },
  } as unknown as PluginServerContext))!
  await saveProject({
    id: 'p1',
    name: 'Game',
    root,
    uproject: path.join(root, 'Game.uproject'),
    engine: { dir: '', version: '5.4', association: '' },
    addedAt: '1',
  } as unknown as UeProject)
})
after(async () => {
  await plugin.stop?.()
  await rm(base, { recursive: true, force: true })
})

/** 一轮对话：面板给什么就是什么；dryRun 不读引擎信息 */
async function runOf(run: Partial<PluginRun>, cfg: PluginConfig = {}) {
  config = cfg
  const r = (await plugin.tools!({
    taskId: 't1',
    projectId: 'p1',
    mode: 'agent',
    agentName: 'x',
    skills: [],
    resume: false,
    dryRun: true,
    ...run,
  } as PluginRun)) as PluginRunTools
  return { hint: r.hint, tools: await r.servers[0]!.tools() }
}

const direct = (tools: McpTool[]) => tools.filter((x) => !x.deferFor?.includes('coordinate')).map((x) => x.name)
/** 交给 Agent 的定义：去掉函数和 deferFor（只有面板认），逐个比说明和参数 */
const defs = (tools: McpTool[]) => tools.map(({ deferFor: _d, call: _c, targets: _t, ...d }) => d)

test('协调器：直接带的只有状态和 GameTest，其余都标成收起来；用法说明里只叫它直接调这两个', async () => {
  const r = await runOf({ kind: 'parent', parentMode: 'coordinate' })
  assert.deepEqual(direct(r.tools).sort(), [...COORDINATOR_TOOLS].sort())
  assert.equal(r.tools.length, 24, '收起来的还在，面板要用它们的说明和执行')
  assert.equal(r.hint, COORDINATOR_HINT)
  // 说明里提到的工具名：不是直接带着的，就得写成经 more_tools 调的样子（ue/ue_log）
  const named = [...COORDINATOR_HINT.matchAll(/(ue\/)?(ue_[a-z]+(?:_[a-z]+)*)/g)]
  for (const [, viaMore, name] of named) assert.ok(viaMore || COORDINATOR_TOOLS.includes(name!), name)
})

test('全能对话、子对话、工作流节点和旧面板（不给模式）：工具定义逐个一样，用法说明还是全带的那份', async () => {
  const full = await runOf({ kind: 'child' })
  assert.match(full.hint!, /ue_set 改/)
  const cases: [string, Partial<PluginRun>][] = [
    ['全能', { kind: 'parent', parentMode: 'solo' }],
    ['旧面板上的父对话', { kind: 'parent' }],
    ['协调器派出的子任务', { kind: 'parent', conversation: false }],
    ['工作流节点', { kind: 'workflow', mode: 'workflow' }],
    ['Bug 对话', { kind: 'bug' }],
  ]
  for (const [name, run] of cases) {
    const r = await runOf(run)
    assert.deepEqual(defs(r.tools), defs(full.tools), name)
    assert.ok(r.hint!.startsWith(full.hint!), name)
    assert.doesNotMatch(r.hint!, /more_tools/, name)
    // 全能对话用户要求时自己跑 GameTest（uekit/gt-parent.ts），不能再告诉它「交给子对话」；旧面板分不出来，照旧告诉
    assert.equal(r.hint!.includes(PARENT_HINT), !run.parentMode && run.kind === 'parent', name)
  }
})

test('跑 GameTest：全能对话先弹授权卡问用户，用户没同意就不跑；协调器直接拒绝，不弹卡', async () => {
  const call = async (parentMode: string) => {
    let asked = 0
    const { tools } = await runOf({ kind: 'parent', parentMode })
    const r = await tools
      .find((x) => x.name === 'ue_gametest')!
      .call({ action: 'run', scenario: 'a.json' }, {
        taskId: 't1',
        confirm: async () => ((asked += 1), { allow: false }),
      } as unknown as McpCallContext)
    return { asked, text: JSON.stringify(r) }
  }
  const solo = await call('solo')
  assert.equal(solo.asked, 1)
  assert.match(solo.text, /用户没同意在游戏里测试/)
  const coordinate = await call('coordinate')
  assert.equal(coordinate.asked, 0)
  assert.ok(coordinate.text.includes(PARENT_DENY_TEXT))
})

test('参数选了「全部直接带」：协调器一个不收，用法说明也换回来；续接的会话不重复给说明', async () => {
  const all = { coordinatorTools: 'all' }
  const r = await runOf({ kind: 'parent', parentMode: 'coordinate' }, all)
  assert.equal(direct(r.tools).length, 24)
  assert.match(r.hint!, /ue_set 改/)
  assert.equal((await runOf({ kind: 'parent', parentMode: 'coordinate', resume: true })).hint, undefined)
  const catalog = async (cfg: PluginConfig) => {
    config = cfg
    return (await plugin.catalog!())!.servers[0]!
  }
  // 设置 →「MCP」：收起来的标出来，协调器那份说明也看得到
  assert.deepEqual(direct((await (await catalog({})).tools()) as McpTool[]).sort(), [...COORDINATOR_TOOLS].sort())
  assert.ok((await catalog({})).hint!.includes(COORDINATOR_HINT))
  assert.ok(!(await catalog(all)).hint!.includes(COORDINATOR_HINT))
})
