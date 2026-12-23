// 文档根存盘（write.ts）和改名、删除（move.ts）在 P4 工作区里的行为：假 p4 在 fake-p4.mjs，回的话照真的抄。
// 用法：npm test -- ue server/doc-files/doc-files.test.ts（要 .panel：签出规则用面板真的那一份）
import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { beforeEach, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import type { PluginServerContext } from '../../../sdk/server.ts'
import type { UeProject } from '../types.ts'

const base = mkdtempSync(path.join(tmpdir(), 'ue-doc-files-'))
// 面板模块读这两个：假 p4 排在 PATH 最前面，数据目录不碰本机真的那份
process.env.AGENT_PANEL_DATA = path.join(base, 'panel')
const bin = path.join(base, 'bin')
process.env.PATH = `${bin}${path.delimiter}${process.env.PATH}`

const { setCtx, writeJson } = await import('../util.ts')
const { editFavs, favFile } = await import('../favorites.ts')
const { setDocsRootForTest } = await import('../doc-root.ts')
const { scenarioAction } = await import('../uekit/gt-files.ts')
const { libraryAction } = await import('../uekit/gt-library/index.ts')
const { forgeCreateConfig, forgeSaveConfig } = await import('../uekit/forge-config-io.ts').then(async (a) => ({
  ...a,
  ...(await import('../uekit/forge-files.ts')),
}))
const { writeGm } = await import('../store.ts')
const { writeDocFile } = await import('./write.ts')
const { copyIntoDocs } = await import('./move.ts')
const { withUntracked } = await import('./untracked.ts')
const { handle } = await import('../api.ts')
const { ueTools } = await import('../tools.ts')
const { saveProject } = await import('../registry.ts')

const posix = { skip: process.platform === 'win32' ? '假 p4 是 shell 脚本' : false }

interface State {
  root: string
  down?: boolean
  depot: Record<string, 1>
  opened: Record<string, { action: string; change: string; from?: string; to?: string }>
  calls: string[][]
}
const stateFile = path.join(bin, 'state.json')
const state = () => JSON.parse(readFileSync(stateFile, 'utf8')) as State
const patch = (f: (s: State) => void) => {
  const s = state()
  f(s)
  writeFileSync(stateFile, JSON.stringify(s))
}
const calls = () => state().calls.filter((a) => a[0] !== '-ztag')
/** 打开着的文件：相对场景根 → 动作 */
const opened = () =>
  Object.fromEntries(Object.entries(state().opened).map(([f, o]) => [path.relative(root, f), o.action]))

let n = 0
let project = ''
/** 场景根 */
let root = ''
const at = (rel: string) => path.join(root, rel)
const read = (rel: string) => JSON.parse(readFileSync(at(rel), 'utf8')) as Record<string, unknown>
/** 放一份库里有、没签出的文件（只读） */
const inDepot = (rel: string, doc: unknown = { name: path.basename(rel, '.json'), steps: [] }) => {
  mkdirSync(path.dirname(at(rel)), { recursive: true })
  writeFileSync(at(rel), JSON.stringify(doc))
  chmodSync(at(rel), 0o444)
  patch((s) => void (s.depot[at(rel)] = 1))
}
/** 库操作的结果，带上这期间没记进 P4 的说明（网页、Agent 的工具都是这样套一层） */
const lib = async (action: string, a: Record<string, unknown>) => {
  const { result, untracked } = await withUntracked(() => libraryAction(project, { root, action, ...a }))
  return { ...(result as { refs?: number; history?: number }), untracked }
}

beforeEach(() => {
  const ws = path.join(base, `ws${n++}`)
  project = path.join(ws, 'Game')
  root = path.join(project, 'docs', 'GameTest')
  mkdirSync(root, { recursive: true })
  mkdirSync(bin, { recursive: true })
  writeFileSync(path.join(ws, '.p4config'), 'P4CLIENT=ws\n')
  const fake = fileURLToPath(new URL('./fake-p4.mjs', import.meta.url))
  writeFileSync(path.join(bin, 'fake.mjs'), readFileSync(fake))
  writeFileSync(path.join(bin, 'p4'), `#!/bin/sh\nexec "${process.execPath}" "${bin}/fake.mjs" "$@"\n`, { mode: 0o755 })
  writeFileSync(stateFile, JSON.stringify({ root: ws, depot: {}, opened: {}, calls: [] } satisfies State))
  setCtx({
    dataDir: path.join(base, 'data'),
    log: { info: () => undefined, warn: () => undefined },
    t: (zh: string, v?: Record<string, string | number>) =>
      zh.replace(/\{(\w+)\}/g, (_, k: string) => String(v?.[k] ?? '')),
  } as unknown as PluginServerContext)
})

test('GameTest、AssetForge 页存盘：没签出的只读文件先 p4 edit 再写，已经打开着的不动', posix, async () => {
  inDepot('a.json')
  await scenarioAction(project, { root, path: 'a.json', action: 'save', text: '{"name":"a","steps":[1]}' })
  assert.deepEqual(read('a.json').steps, [1])
  assert.deepEqual(calls(), [['edit', '-c', 'default', at('a.json')]])
  await forgeSaveConfig(project, { root, path: 'a.json', text: '{"x":2}' })
  assert.equal(read('a.json').x, 2)
  assert.equal(calls().length, 1)
})

test('新建的脚本、配置写完 p4 add；已有同名配置不覆盖', posix, async () => {
  await lib('create', { name: 'new', dir: '' })
  await forgeCreateConfig(project, { root, path: 'umg/c.json', text: '{}' })
  assert.deepEqual(opened(), { 'new.json': 'add', 'umg/c.json': 'add' })
  await assert.rejects(forgeCreateConfig(project, { root, path: 'umg/c.json', text: '{"x":1}' }), /已经有这份配置/)
  assert.deepEqual(read('umg/c.json'), {})
})

test('收藏连点几下：写之前要等 P4，也不会把前一次的改动丢了', posix, async () => {
  const p = { id: 'fav', root: project } as Parameters<typeof editFavs>[0]
  setDocsRootForTest('fav', path.join(project, 'docs'))
  await Promise.all(['/Game/A', '/Game/B', '/Game/C'].map((x) => editFavs(p, { action: 'add', path: x })))
  assert.deepEqual(JSON.parse(readFileSync(favFile(p), 'utf8')), { folders: ['/Game/A', '/Game/B', '/Game/C'] })
  assert.deepEqual(calls(), [['add', '-c', 'default', favFile(p)]])
})

test('不归 P4 管的不问 P4：没有 P4 配置的目录、插件数据目录；在工作区外的不报错', posix, async () => {
  const out = path.join(base, 'plain', `d${n}`, 'x.json')
  await writeDocFile(out, '1')
  await writeDocFile(path.join(base, 'data', 'gm', 'p.json'), '2')
  await writeJson(at('../Saved.json'), 3)
  assert.equal(state().calls.length, 0)
  assert.equal(readFileSync(out, 'utf8'), '1')
  // 目录上面有 P4 配置、但文件不在这个 client 的根下
  patch((s) => void (s.root = path.join(s.root, 'elsewhere')))
  await writeDocFile(at('b.json'), '4')
  assert.equal(readFileSync(at('b.json'), 'utf8'), '4')
  assert.deepEqual(state().opened, {})
})

test('P4 连不上：照样存；真的存不进去时说清是哪个文件、去签出', posix, async () => {
  inDepot('a.json')
  patch((s) => void (s.down = true))
  await scenarioAction(project, { root, path: 'a.json', action: 'save', text: '{"name":"a2"}' })
  assert.equal(read('a.json').name, 'a2')
  assert.equal(calls().length, 0)
  // 原因带回给办这件事的那次请求：同一个原因合成一条，多了只点前几个文件名；别的请求看不到
  const saved = await withUntracked(async () => {
    for (const f of ['a', 'b', 'c', 'd']) await writeDocFile(at(`${f}.json`), '{"name":"3"}')
  })
  assert.match(saved.untracked, /a\.json、b\.json、c\.json 等 4 个：.*Connect to server failed/)
  assert.equal((await withUntracked(async () => {})).untracked, '')
  // 目标位置写不进去（这里放一个同名文件夹充当）：不是权限类的错误原样抛出
  mkdirSync(at('dir.json/x'), { recursive: true })
  await assert.rejects(writeDocFile(at('dir.json'), '1'))
  // 权限类的：没权限写的目录（root 用户拦不住，跳过）
  if (process.getuid?.() !== 0) {
    mkdirSync(at('ro'))
    chmodSync(at('ro'), 0o555)
    await assert.rejects(writeDocFile(at('ro/a.json'), '1'), /存不了 .*ro\/a\.json.*P4V/)
  }
})

test('改名：先签出再 p4 move，场景里的 name 和引用它的 call 跟着改', posix, async () => {
  inDepot('common/login.json')
  inDepot('daily/a.json', { name: 'a', steps: [{ action: 'call', script: 'common/login' }] })
  const r = await lib('move', { path: 'common/login.json', name: '登录@1' })
  assert.equal(r.untracked, '')
  assert.equal(r.refs, 1)
  assert.deepEqual(opened(), {
    'common/login.json': 'move/delete',
    'common/登录@1.json': 'move/add',
    'daily/a.json': 'edit',
  })
  assert.equal(existsSync(at('common/login.json')), false)
  assert.equal(read('common/登录@1.json').name, '登录@1')
  assert.ok(statSync(at('common/登录@1.json')).mode & 0o200)
})

test(
  '移动文件夹：库里的一起 p4 move，本地没进库的只挪文件，刚删掉的不算没记上；历史在 Saved 里不碰 P4',
  posix,
  async () => {
    inDepot('common/a.json')
    inDepot('common/b.json')
    inDepot('common/gone.json')
    await lib('delete', { path: 'common/gone.json' })
    writeFileSync(at('common/local.json'), '{}')
    const history = path.join(project, 'Saved', 'GameTest', 'history.json')
    mkdirSync(path.dirname(history), { recursive: true })
    writeFileSync(history, JSON.stringify({ scenarios: { 'common/a.json': [1] } }))
    mkdirSync(at('lib'))
    const r = await lib('move', { path: 'common', toDir: 'lib' })
    assert.equal(r.untracked, '')
    assert.equal(r.history, 1)
    assert.deepEqual(opened(), {
      'common/a.json': 'move/delete',
      'common/b.json': 'move/delete',
      'common/gone.json': 'delete',
      'lib/common/a.json': 'move/add',
      'lib/common/b.json': 'move/add',
    })
    assert.ok(existsSync(at('lib/common/local.json')))
    assert.equal(state().calls.filter((a) => a.some((x) => x.includes('Saved'))).length, 0)
  },
)

test('删除：库里的 p4 delete；签出过的留在原来的变更列表；刚新建的取消 add；改过名的删掉原来那个', posix, async () => {
  for (const f of ['a', 'b', 'c']) inDepot(`d/${f}.json`)
  patch((s) => void (s.opened[at('d/b.json')] = { action: 'edit', change: '12' }))
  await lib('create', { name: 'fresh', dir: 'd' })
  await lib('move', { path: 'd/c.json', name: 'c2' })
  assert.equal(opened()['d/c2.json'], 'move/add')
  const r = await lib('delete', { path: 'd' })
  assert.equal(r.untracked, '')
  assert.equal(existsSync(at('d')), false)
  assert.deepEqual(opened(), { 'd/a.json': 'delete', 'd/b.json': 'delete', 'd/c.json': 'delete' })
  assert.equal(state().opened[at('d/b.json')].change, '12')
})

test('删掉一个再把别的改成它的名字：p4 move 不肯，记成旧的删除、新的签出', posix, async () => {
  inDepot('old.json')
  inDepot('new.json')
  await lib('delete', { path: 'old.json' })
  const r = await lib('move', { path: 'new.json', name: 'old' })
  assert.equal(r.untracked, '')
  assert.deepEqual(opened(), { 'old.json': 'edit', 'new.json': 'delete' })
  assert.equal(read('old.json').name, 'old')
})

test('还挂着没提交的删除、又有了新内容的位置：记成改动，不会提交成删除', posix, async () => {
  // 两个脚本换名字：a → tmp、b → a、tmp → b
  inDepot('a.json')
  inDepot('b.json')
  await lib('move', { path: 'a.json', name: 'tmp' })
  await lib('move', { path: 'b.json', name: 'a' })
  assert.deepEqual(opened(), { 'a.json': 'edit', 'b.json': 'delete', 'tmp.json': 'add' })
  await lib('move', { path: 'tmp.json', name: 'b' })
  assert.deepEqual(opened(), { 'a.json': 'edit', 'b.json': 'edit' })
  // 删掉（或改名走）又新建同名的；留在原来的变更列表
  inDepot('c.json')
  patch((s) => void (s.opened[at('c.json')] = { action: 'edit', change: '12' }))
  await lib('delete', { path: 'c.json' })
  await lib('create', { name: 'c', dir: '' })
  assert.deepEqual(state().opened[at('c.json')], { action: 'edit', change: '12' })
  inDepot('d.json')
  await lib('move', { path: 'd.json', name: 'd2' })
  await lib('create', { name: 'd', dir: '' })
  assert.equal(opened()['d.json'], 'edit')
  assert.equal(opened()['d2.json'], 'add')
  // 删掉、改名走以后 UE 里重录了同名的：文件不是面板写的，下一次存盘时改过来
  for (const [name, away] of [
    ['e', () => lib('delete', { path: 'e.json' })],
    ['f', () => lib('move', { path: 'f.json', name: 'f2' })],
  ] as const) {
    inDepot(`${name}.json`)
    await away()
    writeFileSync(at(`${name}.json`), `{"name":"${name}"}`)
    await scenarioAction(project, { root, path: `${name}.json`, action: 'save', text: `{"name":"${name}","steps":[]}` })
    assert.equal(opened()[`${name}.json`], 'edit')
  }
})

test('内容没变的不写、不签出：只改了对象列表时 gm.json 不进变更列表', posix, async () => {
  const p = { id: 'gm', root: project } as Parameters<typeof writeGm>[0]
  setDocsRootForTest('gm', path.join(project, 'docs'))
  const gm = await writeGm(p, { version: 2 })
  // 当成都已经提交过
  patch((s) => {
    s.depot = { ...s.depot, ...(Object.fromEntries(Object.keys(s.opened).map((f) => [f, 1])) as Record<string, 1>) }
    s.opened = {}
  })
  await writeGm(p, { ...gm, objects: [{ name: '背包', ref: { class: 'WBP_Bag_C' }, folder: 'UI' }] })
  assert.deepEqual(
    Object.keys(opened()).map((f) => path.basename(f)),
    ['objects.json'],
  )
})

test('AssetForge 配置：几处差不多同时改同一份，不互相盖掉', posix, async () => {
  inDepot('w.json', { fragment: 'umg' })
  const mtime = statSync(at('w.json')).mtime.toISOString()
  const save = (x: number) => forgeSaveConfig(project, { root, path: 'w.json', text: `{"x":${x}}`, mtime })
  const two = await Promise.allSettled([save(1), save(22)])
  assert.deepEqual(
    two.map((r) => r.status),
    ['fulfilled', 'rejected'],
  )
  assert.equal(read('w.json').x, 1)
  const made = await Promise.allSettled(
    [1, 2].map((x) => forgeCreateConfig(project, { root, path: 'n.json', text: `{"x":${x}}` })),
  )
  // 新建要先建目录再排队，哪个先排上不一定（CI 上偶尔反过来）：只能成一个，盘上是成的那份
  assert.deepEqual(made.map((r) => r.status).sort(), ['fulfilled', 'rejected'])
  assert.equal(read('n.json').x, made.findIndex((r) => r.status === 'fulfilled') + 1)
})

test('正在存的脚本马上改名：等存完再挪，不会在老地方又写出一份', posix, async () => {
  inDepot('a.json')
  const saving = scenarioAction(project, { root, path: 'a.json', action: 'save', text: '{"name":"a","steps":[7]}' })
  await lib('move', { path: 'a.json', name: 'b' })
  await saving
  assert.equal(existsSync(at('a.json')), false)
  assert.deepEqual(read('b.json'), { name: 'b', steps: [7] })
})

test('P4 连不上时改名、删除照样做，返回里说明没记进 P4；移走的去掉只读，以后还存得进去', posix, async () => {
  inDepot('a.json')
  inDepot('b.json')
  inDepot('dir/x.json')
  patch((s) => void (s.down = true))
  const moved = await lib('move', { path: 'a.json', name: 'a2' })
  assert.match(moved.untracked, /a2\.json：.*Connect to server failed/)
  // 改名和跟着改的内容各问了一次 P4，同一个原因只说一遍
  assert.equal(moved.untracked.split('Connect to server failed').length, 2)
  assert.ok(existsSync(at('a2.json')))
  await lib('move', { path: 'dir', name: 'dir2' })
  assert.ok(statSync(at('dir2/x.json')).mode & 0o200)
  const gone = await lib('delete', { path: 'b.json' })
  assert.match(gone.untracked, /b\.json：.*Connect to server failed/)
  assert.equal(existsSync(at('b.json')), false)
})

test('旧目录并进文档根：新拷的 p4 add 并去掉只读，已有的同名文件不覆盖', posix, async () => {
  const old = path.join(project, 'legacy')
  mkdirSync(path.join(old, 'sub'), { recursive: true })
  writeFileSync(path.join(old, 'sub', 'x.json'), '"old"', { mode: 0o444 })
  writeFileSync(path.join(old, 'keep.json'), '"old"')
  writeFileSync(at('keep.json'), '"mine"')
  await copyIntoDocs(old, root)
  assert.deepEqual(opened(), { 'sub/x.json': 'add' })
  assert.ok(statSync(at('sub/x.json')).mode & 0o200)
  assert.equal(readFileSync(at('keep.json'), 'utf8'), '"mine"')
})

test('网页的请求、Agent 的工具调用：没记进 P4 的说明都跟着结果带回来，记上了的不带', posix, async () => {
  await saveProject({
    id: 'gp',
    root: project,
    name: 'G',
    uname: 'G',
    uproject: path.join(project, 'G.uproject'),
    engine: { dir: '', version: '5.4', association: '' },
    perms: {},
    addedAt: '1',
  } as unknown as UeProject)
  const post = async (b: Record<string, unknown>) => {
    const req = new Request('http://local/p/gp/ext/gt/library', {
      method: 'POST',
      body: JSON.stringify({ root, ...b }),
    })
    return (await (await handle(req)).json()) as { path?: string; error?: string; untracked?: string }
  }
  assert.deepEqual(await post({ action: 'create', name: 'ok', dir: '' }).then((r) => [r.error, r.untracked]), [
    undefined,
    undefined,
  ])
  patch((s) => void (s.down = true))
  const web = await post({ action: 'create', name: 'offline', dir: '' })
  assert.equal(web.path, 'offline.json')
  assert.match(web.untracked ?? '', /offline\.json：.*Connect to server failed/)

  const tool = ueTools('gp', project, 'A').find((x) => x.name === 'ue_gametest')!
  const r = await tool.call(
    { action: 'edit', scenario: 'by-agent', edits: [{ op: 'scaffold', goal: '点登录后进大厅' }] },
    { taskId: 't1' } as never,
  )
  assert.match(JSON.stringify(r.content.at(-1)), /by-agent\.json：.*Connect to server failed/)
})
