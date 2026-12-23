// 团队共用的 JSON 坏了（合并冲突标记、更新的插件存的）：读要报出是哪个文件，写要拒绝、文件一个字都不动。
// 以前读不出来当成空的，下一次保存就把整份盖掉。用法：npm test（不需要 UE）
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { before, test } from 'node:test'
import type { PluginServerContext } from '../../sdk/server.ts'
import { detect } from './detect.ts'
import { setDocsRootForTest } from './doc-root.ts'
import { editFavs, readFavs } from './favorites.ts'
import { saveLuaBuildConfig } from './lua-build/config.ts'
import { startLuaBuild } from './lua-build/run.ts'
import { editSnippets, listSnippets } from './lua-debug/snippets.ts'
import { luaGmRoute } from './lua-gm/api.ts'
import { patchConfig, readConfig } from './lua-gm/config.ts'
import type { LuaGmScan } from './lua-gm/types.ts'
import { ensureLuaConfig, readLuaSettings, saveLuaSettings } from './lua/settings.ts'
import { objLibFile, readObjLib, writeObjLib } from './obj-lib/store.ts'
import type { OpCtx } from './ops.ts'
import { getProject, saveProject } from './registry.ts'
import { gmFile, readGm, writeGm } from './store.ts'
import type { UeProject } from './types.ts'
import { expandDoc } from './uekit/gt-expand/index.ts'
import { luaFnFile, needLuaFns, writeLuaFns } from './uekit/gt-luafn/store.ts'
import { editLuaExclude, readLuaExclude } from './uekit/gt-ref/lua-exclude.ts'
import { readJsonLoose, setCtx } from './util.ts'

let base = ''
const fill = (zh: string, v?: Record<string, string | number>) =>
  zh.replace(/\{(\w+)\}/g, (m, k: string) => String(v?.[k] ?? m))

before(async () => {
  base = await mkdtemp(path.join(tmpdir(), 'ue-json-'))
  setCtx({
    dataDir: path.join(base, 'data'),
    config: () => ({}),
    log: { info: () => undefined, warn: () => undefined },
    pages: { push: () => undefined },
    t: fill,
  } as unknown as PluginServerContext)
})

/** 一个新项目：文档根在自己的目录里 */
async function project(id: string) {
  const root = path.join(base, id, 'Game')
  const docs = path.join(base, id, 'docs')
  await mkdir(root, { recursive: true })
  setDocsRootForTest(id, docs)
  const p = { id, root, name: id, addedAt: '2026-01-01', perms: {} } as unknown as UeProject
  return { p, dir: path.join(docs, 'AgentPanel', 'UE') }
}

const CONFLICT = `{
<<<<<<< HEAD
  "a": 1
=======
  "a": 2
>>>>>>> theirs
}
`

/** 每个共用文件：怎么读、怎么写（写的内容都是合法的，没有坏文件时存得进去） */
const STORES: { name: string; read: (p: UeProject) => Promise<unknown>; write: (p: UeProject) => Promise<unknown> }[] =
  [
    { name: 'gm.json', read: readGm, write: (p) => writeGm(p, { version: 2, macros: [] }) },
    {
      name: 'objects.json',
      read: (p) => readObjLib(p, gmFile(p)),
      write: (p) => writeObjLib(p, gmFile(p), { objects: [{ name: '我', src: '@pawn' }], objFolders: [] }),
    },
    { name: 'favorites.json', read: readFavs, write: (p) => editFavs(p, { action: 'add', path: '/Game/UI' }) },
    {
      name: 'lua-snippets.json',
      read: listSnippets,
      write: (p) => editSnippets(p, { action: 'save', name: 'a', code: 'return 1' }),
    },
    {
      name: 'gametest-lua.json',
      read: needLuaFns,
      write: (p) => writeLuaFns(p, { kind: 'gametest-lua', version: 1, fns: [] }),
    },
    { name: 'lua.json', read: readLuaSettings, write: (p) => saveLuaSettings(p, { objectKey: 'Object' }) },
    { name: 'lua-gm.json', read: readConfig, write: (p) => patchConfig(p, { files: ['a.lua'] }) },
    {
      name: 'lua-class-exclude.json',
      read: readLuaExclude,
      write: (p) => editLuaExclude(p, { action: 'add', dir: 'UI/Test' }),
    },
  ]

for (const s of STORES)
  test(`${s.name} 坏了：读报出是哪个文件，保存被拒绝、文件不变`, async () => {
    const { p, dir } = await project(`bad-${s.name}`)
    // 没有文件时照常能存（坏文件的拒绝不能连正常的也拦了）
    await s.read(p)
    await s.write(p)
    const file = path.join(dir, s.name)
    await mkdir(dir, { recursive: true })
    await writeFile(file, CONFLICT)
    const bad = (e: Error) => e.message.startsWith(file) && e.message.includes('不是合法 JSON')
    await assert.rejects(async () => s.read(p), bad)
    await assert.rejects(async () => s.write(p), bad)
    assert.equal(await readFile(file, 'utf8'), CONFLICT)
  })

test('版本不认识的不当成空的：gm.json、objects.json、函数库都拒绝保存', async () => {
  const { p, dir } = await project('newer')
  await mkdir(dir, { recursive: true })
  const NEWER = JSON.stringify({ version: 99, macros: [{ id: 'm', name: '宏', steps: [] }], objects: [] })
  for (const [file, write] of [
    [gmFile(p), () => writeGm(p, { version: 2 })],
    [objLibFile(p), () => writeObjLib(p, gmFile(p), { objects: [], objFolders: [] })],
    [luaFnFile(p), () => writeLuaFns(p, { kind: 'gametest-lua', version: 1, fns: [] })],
  ] as const) {
    await writeFile(file, NEWER)
    await assert.rejects(write, /版本是 99/)
    assert.equal(await readFile(file, 'utf8'), NEWER)
    await writeFile(file, 'null')
  }
})

test('字段对不上（合并时漏了一行）：报出是哪个文件的哪个字段，保存被拒绝、文件不变', async () => {
  const { p, dir } = await project('shape')
  await mkdir(dir, { recursive: true })
  const gm = JSON.stringify({ version: 2, common: [{ label: 'stat fps' }] })
  await writeFile(gmFile(p), gm)
  const named = (file: string, at: string) => (e: Error) =>
    e.message.startsWith(file) && e.message.includes('格式不对') && e.message.includes(at)
  await assert.rejects(readGm(p), named(gmFile(p), 'common.0.key'))
  await assert.rejects(writeGm(p, { version: 2 }), named(gmFile(p), 'common.0.key'))
  assert.equal(await readFile(gmFile(p), 'utf8'), gm)

  await writeFile(gmFile(p), JSON.stringify({ version: 2 }))
  await writeFile(objLibFile(p), JSON.stringify({ version: 1, objects: [{ name: 1 }] }))
  await assert.rejects(readGm(p), named(objLibFile(p), 'objects.0.name'))
})

test('lua-gm.json 坏了：扫描结果标明是配置坏了，设置弹窗靠它锁住保存', async () => {
  const { p, dir } = await project('lua-gm-scan')
  await mkdir(dir, { recursive: true })
  const file = path.join(dir, 'lua-gm.json')
  await writeFile(file, CONFLICT)
  const { scan } = (await luaGmRoute({ project: p } as OpCtx, 'GET lua-gm', {})) as { scan: LuaGmScan }
  assert.equal(scan.configBroken, true)
  assert.ok(scan.error?.startsWith(file))
})

test('整份存 GM：objects.json 坏了时 gm.json 也不写，不留下一份新一份旧', async () => {
  const { p } = await project('both')
  await writeGm(p, { version: 2, macros: [{ id: 'm', name: '宏', steps: [] }] })
  const gm = await readFile(gmFile(p), 'utf8')
  await writeFile(objLibFile(p), CONFLICT)
  await assert.rejects(writeGm(p, { version: 2, macros: [] }), /objects\.json 不是合法 JSON/)
  assert.equal(await readFile(gmFile(p), 'utf8'), gm)
})

test('没有版本号的旧 gm.json 一次性升级，宏还在；搬家前的旧文件坏了也报出来', async () => {
  const { p, dir } = await project('old')
  await mkdir(dir, { recursive: true })
  const macros = [{ id: 'm', name: '宏', steps: [] }]
  await writeFile(gmFile(p), JSON.stringify({ favGm: ['a'], macros }))
  assert.deepEqual((await readGm(p)).macros, macros)
  assert.equal((JSON.parse(await readFile(gmFile(p), 'utf8')) as { version: number }).version, 2)

  const b = await project('old-bad')
  const old = path.join(b.p.root, '.agent-panel', 'ue', 'gm.json')
  await mkdir(path.dirname(old), { recursive: true })
  await writeFile(old, CONFLICT)
  await assert.rejects(readGm(b.p), (e: Error) => e.message.startsWith(old))
})

test('lua-build.json 坏了：项目照样取得到，编译和改共用设置报出原因、文件不变', async () => {
  const { p, dir } = await project('build')
  const file = path.join(dir, 'lua-build.json')
  await mkdir(dir, { recursive: true })
  await writeFile(file, CONFLICT)
  await saveProject({ ...p, luaBuild: { autoReload: false } } as UeProject)
  // 每个页面、每个工具的第一步都是取项目：这里抛错整个 UE 页都打不开
  const got = await getProject('build')
  assert.equal(got?.luaBuild?.autoReload, false)
  await assert.rejects(startLuaBuild({ project: got } as unknown as OpCtx, 'full'), /lua-build\.json 不是合法 JSON/)
  await assert.rejects(saveLuaBuildConfig(got!, { fullTool: 'build-lua' }), /lua-build\.json 不是合法 JSON/)
  // 只改本机的习惯不碰共用文件，照样能存
  await saveLuaBuildConfig(got!, { autoReload: true })
  assert.equal((await getProject('build'))?.luaBuild?.autoReload, true)
  assert.equal(await readFile(file, 'utf8'), CONFLICT)
})

test('Lua 设置坏了：不下发给 UE、也不拦 Lua 和 GameTest 操作', async () => {
  const { p, dir } = await project('push')
  await mkdir(dir, { recursive: true })
  await writeFile(path.join(dir, 'lua.json'), CONFLICT)
  const sent: string[] = []
  await ensureLuaConfig(p, { pid: 991 }, 'lua.get', async (op) => sent.push(op))
  assert.deepEqual(sent, [])
})

test('函数库坏了：存脚本不失败，展开问题里说清是文件坏了，不说「函数库里没有」', async () => {
  const { p, dir } = await project('expand')
  await mkdir(dir, { recursive: true })
  await writeFile(luaFnFile(p), CONFLICT)
  const doc = { steps: [{ action: 'luafn', fn: '背包.数量', args: {} }] }
  const r = await expandDoc(p, doc as never)
  assert.equal(r.doc, doc)
  assert.match(r.issues.map((i) => i.message).join(), /gametest-lua\.json 不是合法 JSON/)
})

test('.uproject 有合并冲突：检测报出文件，不说「没找到引擎」', async () => {
  const { p } = await project('uproject')
  await writeFile(path.join(p.root, 'Game.uproject'), CONFLICT)
  const r = await detect(p.root)
  assert.equal(r.ok, false)
  assert.equal(r.broken, true)
  assert.match(r.error ?? '', /Game\.uproject 不是合法 JSON/)
})

test('readJsonLoose：坏文件、没有文件都给默认值（本机缓存用）', async () => {
  const file = path.join(base, 'cache.json')
  assert.deepEqual(await readJsonLoose(file, { a: 0 }), { a: 0 })
  await writeFile(file, '{"a":')
  assert.deepEqual(await readJsonLoose(file, { a: 0 }), { a: 0 })
})
