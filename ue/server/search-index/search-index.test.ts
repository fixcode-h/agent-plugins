// 跳转本地索引：读 UEToVS 的 blueprints.jsonl.gz / lua-index.json，没有时扫磁盘（按目录增量）。
// 用法：node --test ue/server/search-index/search-index.test.ts（Node 22 直接跑 .ts，不需要 UE、UEToVS）
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { after, before, test } from 'node:test'
import { gzipSync } from 'node:zlib'
import type { PluginServerContext } from '../../../sdk/server.ts'
import type { UeProject } from '../types.ts'
import { setCtx } from '../util.ts'
import { assetScanner, diskAssets } from './disk.ts'
import { searchIndex } from './index.ts'
import { readUetovsAssets } from './uetovs.ts'

let base = ''
let root = ''

const touch = async (f: string, body = '') => {
  await mkdir(path.dirname(f), { recursive: true })
  await writeFile(f, body)
}
const project = (id: string, r = root) => ({ id, root: r, engineDir: '', engine: { dir: '' } }) as unknown as UeProject

before(async () => {
  base = await mkdtemp(path.join(tmpdir(), 'ue-index-'))
  root = path.join(base, 'Proj')
  await touch(path.join(root, 'Content', 'Characters', 'BP_Hero.uasset'))
  await touch(path.join(root, 'Content', 'Maps', 'Main.umap'))
  await touch(path.join(root, 'Content', 'Maps', '__ExternalActors__', 'A', 'X1.uasset'))
  await touch(path.join(root, 'Plugins', 'Kit', 'Kit.uplugin'), JSON.stringify({ CanContainContent: true }))
  await touch(path.join(root, 'Plugins', 'Kit', 'Content', 'UI', 'WBP_Bag.uasset'))
  await touch(path.join(root, 'Content', 'Script', 'UI', 'BagPanel.lua'))
})
after(() => rm(base, { recursive: true, force: true }))

test('没有 UEToVS 的索引时扫磁盘：项目和插件 Content、跳过 __ExternalActors__、Lua 模块', async () => {
  const idx = await searchIndex(project('disk'))
  assert.equal(idx.source.assets, 'disk')
  assert.deepEqual(idx.assets.map((a) => a[0]).sort(), [
    '/Game/Characters/BP_Hero.BP_Hero',
    '/Game/Maps/Main.Main',
    '/Kit/UI/WBP_Bag.WBP_Bag',
  ])
  assert.equal(idx.assets.find((a) => a[0].includes('Main'))?.[1], 'World')
  assert.equal(idx.source.lua, 'disk')
  assert.deepEqual(
    idx.lua.map((l) => l[0]),
    ['UI.BagPanel'],
  )
})

test('磁盘增量：没变时版本不变，新加文件后版本变、能搜到', async () => {
  const p = project('disk')
  const a = await searchIndex(p, true)
  const b = await searchIndex(p, true)
  assert.equal(a.version, b.version)
  const dir = path.join(root, 'Content', 'Characters')
  await touch(path.join(dir, 'BP_Enemy.uasset'))
  // 有的文件系统目录时间精度粗，手动往后拨一下，模拟真实的新增
  const later = new Date(Date.now() + 5000)
  await utimes(dir, later, later)
  const c = await searchIndex(p, true)
  assert.notEqual(c.version, b.version)
  assert.ok(c.assets.some((x) => x[0] === '/Game/Characters/BP_Enemy.BP_Enemy'))
})

test('有 UEToVS 的索引时直接用：蓝图带父类、控件蓝图认出来、外层解决方案只要本项目的', async () => {
  const lines = [
    { format: 1 },
    {
      p: path.join(root, 'Content', 'Characters', 'BP_Hero.uasset'),
      o: '/Game/Characters/BP_Hero.BP_Hero',
      pc: '/Script/MyGame.HeroCharacter',
      npc: '/Script/MyGame.HeroCharacter',
      gc: '/Game/Characters/BP_Hero.BP_Hero_C',
      n: ['Foo'],
    },
    {
      p: path.join(root, 'Plugins', 'Kit', 'Content', 'UI', 'WBP_Bag.uasset'),
      pc: '/Script/UMG.UserWidget',
      npc: '/Script/UMG.UserWidget',
    },
    // 名字不像界面、父类是项目自己的 C++ 控件基类：按头文件里的继承链认；子蓝图只写了父蓝图也认
    {
      p: path.join(root, 'Content', 'UI', 'Shop.uasset'),
      o: '/Game/UI/Shop.Shop',
      pc: '/Script/MyGame.PanelBase',
      npc: '/Script/MyGame.PanelBase',
    },
    {
      p: path.join(root, 'Content', 'UI', 'ShopVip.uasset'),
      o: '/Game/UI/ShopVip.ShopVip',
      pc: '/Game/UI/Shop.Shop_C',
    },
    { p: path.join(root, 'Content', 'Data', 'DT_Items.uasset'), o: '/Game/Data/DT_Items.DT_Items' },
    { p: path.join(base, 'Other', 'Content', 'BP_X.uasset'), o: '/Game/BP_X.BP_X' },
  ]
  // 解决方案在项目外层（base）：要按项目目录筛掉 Other 项目
  await touch(
    path.join(base, '.vs', 'UEToVS', 'Blueprints', 'blueprints.jsonl.gz'),
    gzipSync(lines.map((l) => JSON.stringify(l)).join('\n') + '\n') as unknown as string,
  )
  await touch(
    path.join(base, '.vs', 'UEToVS', 'Lua', 'lua-index.json'),
    JSON.stringify({
      format: 1,
      files: [{ path: path.join(root, 'Content', 'Script', 'Game', 'Main.lua'), module: 'Game.Main' }],
    }),
  )
  await touch(
    path.join(root, 'Source', 'MyGame', 'UI', 'PanelBase.h'),
    'UCLASS()\nclass MYGAME_API UPanelBase : public UUserWidget\n{\n};\n',
  )
  const idx = await searchIndex(project('uetovs'))
  assert.equal(idx.source.assets, 'uetovs')
  assert.deepEqual(idx.assets, [
    ['/Game/Characters/BP_Hero.BP_Hero', 'Blueprint', 'HeroCharacter'],
    ['/Kit/UI/WBP_Bag.WBP_Bag', 'WidgetBlueprint', 'UserWidget'],
    ['/Game/UI/Shop.Shop', 'WidgetBlueprint', 'PanelBase'],
    ['/Game/UI/ShopVip.ShopVip', 'WidgetBlueprint', 'Shop'],
    ['/Game/Data/DT_Items.DT_Items', ''],
  ])
  assert.equal(idx.source.lua, 'uetovs')
  assert.deepEqual(
    idx.lua.map((l) => l[0]),
    ['Game.Main'],
  )
})

test('UEToVS 的格式对不上就退回扫磁盘', async () => {
  const r2 = path.join(base, 'Proj2')
  await touch(path.join(r2, 'Content', 'A.uasset'))
  await touch(
    path.join(r2, '.vs', 'UEToVS', 'Blueprints', 'blueprints.jsonl.gz'),
    gzipSync('{"format":99}\n') as unknown as string,
  )
  const idx = await searchIndex(project('fmt', r2))
  assert.equal(idx.source.assets, 'disk')
  assert.deepEqual(idx.assets, [['/Game/A.A', '']])
})

test('面板文件索引给的清单：等长改名、挪到等长的目录后版本都会变，不变时照旧', async () => {
  // 冲着指纹来的：文件数、路径长度、首字都一样，只有中间几个字不同
  let files = ['UI/WBP_BagA.uasset', 'UI/WBP_Main.uasset']
  const content = path.join(base, 'Idx', 'Content')
  const idx = {
    ready: async () => true,
    has: (p: string) => (path.resolve(p) === content ? 'dir' : undefined),
    list: async () => ({ files: files.map((f) => path.join(content, f)), dirs: [] }),
  }
  setCtx({
    dataDir: base,
    config: () => ({}),
    t: (zh: string) => zh,
    log: { info: () => undefined, warn: () => undefined },
    files: { index: async () => idx, touch: () => undefined },
  } as unknown as PluginServerContext)
  const scan = assetScanner()
  const list = async () => (await diskAssets(scan, [{ dir: content, mount: '/Game' }], 'idx')).map((a) => a[0])
  await list()
  const v1 = scan.generation
  await list()
  assert.equal(scan.generation, v1)
  files = ['UI/WBP_BagB.uasset', 'UI/WBP_Main.uasset']
  assert.ok((await list()).includes('/Game/UI/WBP_BagB.WBP_BagB'))
  assert.equal(scan.generation, v1 + 1)
  files = ['UX/WBP_BagB.uasset', 'UI/WBP_Main.uasset']
  await list()
  assert.equal(scan.generation, v1 + 2)
})

test('UEToVS 的索引刚找到就被换掉：当这次没有，不冒成没接住的错误', async () => {
  const gone = { file: path.join(tmpdir(), 'no-such-dir', 'blueprints.jsonl.gz') } as Parameters<
    typeof readUetovsAssets
  >[0]
  assert.equal(await readUetovsAssets(gone, tmpdir(), []), undefined)
})
