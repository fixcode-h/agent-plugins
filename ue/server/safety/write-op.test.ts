// 写操作从占用、发给 UE 到收尾的整条路（runOp），用只回指定内容的假桥接跑。2.28 是用户现在多半装着的版本，回包比 2.29 少很多。
// 用法（在仓库根）：node scripts/test.mjs ue server/safety/write-op.test.ts
import assert from 'node:assert/strict'
import { rmSync, writeFileSync } from 'node:fs'
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { after, test } from 'node:test'
import { undo } from '../actions.ts'
import { readHistory } from '../history.ts'
import { resumeJob } from '../long-ops.ts'
import { runOp, type OpCtx } from '../ops.ts'
import { cleanupFakes, fakeProcess, fakeProject, fakeUe, userCtx, type Reply } from '../test-kit/fake-ue.ts'
import type { UeProject } from '../types.ts'
import { c } from '../util.ts'
import { backupRoot, readBackup } from './backup.ts'
import { noteOwner, ownerOf, userEdited } from './owners.ts'
import { revertPackages, savePackages, scopeOf } from './save.ts'

after(cleanupFakes)

let n = 0
/** 每条单测一个项目：占用按项目 id 记在内存里，共用会互相影响 */
const project = () => fakeProject(`write-op-${++n}`)

/** 一个对话；asked 是弹过的确认卡，allow 为 false 时一律拒绝 */
function agent(p: UeProject, taskId = 'me', allow = true) {
  const asked: { title: string; detail: string }[] = []
  const ctx: OpCtx = {
    project: p,
    actor: { kind: 'agent', taskId },
    confirm: async (req) => {
      asked.push({ title: req.title, detail: String(req.detail ?? '') })
      return { allow } as Awaited<ReturnType<NonNullable<OpCtx['confirm']>>>
    },
  }
  return { ctx, asked }
}

const info = { ok: true, ops: [], batchOps: ['set', 'bp.edit'], worlds: [] }

/** 没写到的操作按「不支持」回，和真桥接一样 */
const ue = (
  p: UeProject,
  ops: Record<string, Reply | object>,
  o: { bridge?: string; kind?: string; pid?: number } = {},
) =>
  fakeUe(p, {
    bridge: '2.28.0',
    ...o,
    reply: (op, args) => {
      const r = { info, 'asset.dirty': dirty(p), ...ops }[op]
      return typeof r === 'function' ? (r as Reply)(op, args) : (r ?? { ok: false, error: `不支持 ${op}` })
    },
  })

const fileOf = (p: UeProject, pkg: string) => path.join(p.root, 'Content', `${pkg.slice('/Game/'.length)}.uasset`)

const dirty = (p: UeProject, ...packages: string[]) => ({
  ok: true,
  items: packages.map((x) => ({ package: x, file: fileOf(p, x) })),
})

async function asset(p: UeProject, pkg: string, text = '旧') {
  await mkdir(path.dirname(fileOf(p, pkg)), { recursive: true })
  await writeFile(fileOf(p, pkg), text)
}

const backups = async (p: UeProject) => (await readdir(backupRoot(p.root)).catch(() => [])).length
const last = async (p: UeProject) => (await readHistory(p.id)).at(-1)
const sent = (u: { calls: { op: string }[] }, op: string) => u.calls.filter((x) => x.op === op).length

test('2.28 放弃改动只回一个数字：照样算成功、放开占用，以前报「packages is not iterable」', async () => {
  const p = await project()
  const { ctx } = agent(p)
  noteOwner(ctx, ['/Game/A'])
  await ue(p, { 'asset.revert': { ok: true, reverted: 1 } })
  const res = await runOp(ctx, 'asset.revert', { packages: ['/Game/A'] })
  assert.equal(res.reverted, 1)
  assert.equal(ownerOf(p, '/Game/A'), undefined)
  assert.equal((await last(p))?.ok, true)
})

test('2.28 分不出包里有没有你手动改的：放弃自己改过的也先问；2.29 由 UE 拦，不多问', async () => {
  for (const [bridge, cards] of [
    ['2.28.0', 1],
    ['2.29.0', 0],
  ] as const) {
    const p = await project()
    const { ctx, asked } = agent(p)
    noteOwner(ctx, ['/Game/A'])
    const u = await ue(p, { 'asset.revert': { ok: true, reverted: ['/Game/A'] } }, { bridge })
    await runOp(ctx, 'asset.revert', { packages: ['/Game/A'] })
    assert.equal(asked.length, cards, bridge)
    // 问过的带 force，UE 不用再拦一次；没问的不能带，不然 2.29 也不拦了
    assert.equal(u.calls.find((x) => x.op === 'asset.revert')?.args.force, cards ? true : undefined)
  }
})

test('不是这个对话改的点名放弃：只问一次，旧版不再多弹一张', async () => {
  const p = await project()
  const { ctx, asked } = agent(p)
  await ue(p, { 'asset.revert': { ok: true, reverted: 1 } })
  await runOp(ctx, 'asset.revert', { packages: ['/Game/ByUser'] })
  assert.equal(asked.length, 1)
})

test('UE 做完了、面板登记出错：说清已经做完、备份留着，以前报成失败还把备份删掉', async () => {
  const p = await project()
  const { ctx } = agent(p)
  await asset(p, '/Game/A')
  await ue(p, {
    'asset.save': () => {
      writeFileSync(fileOf(p, '/Game/A'), '新内容')
      return { ok: true, saved: [fileOf(p, '/Game/A')] }
    },
  })
  // 操作记录写不进去（磁盘满、没权限）
  await mkdir(c().dataDir, { recursive: true })
  await writeFile(path.join(c().dataDir, 'history'), '')
  await assert.rejects(runOp(ctx, 'asset.save', { packages: ['/Game/A'] }), /UE 已经做完了.*不要再做一遍/)
  assert.equal(await backups(p), 1)
})

test('UE 明确说没改成：新占的放开，不然你改了一半的包从此算这个对话改的，会被它顺手存掉、放弃掉', async () => {
  const p = await project()
  const { ctx } = agent(p)
  noteOwner(ctx, ['/Game/Mine'])
  await ue(p, { set: { ok: false, error: '没有这个属性' } })
  await assert.rejects(runOp(ctx, 'set', { path: '/Game/ByUser.ByUser', prop: 'x', value: 1 }), /没有这个属性/)
  assert.equal(ownerOf(p, '/Game/ByUser'), undefined)
  // 本来就是自己改过的照旧
  await assert.rejects(runOp(ctx, 'set', { path: '/Game/Mine', prop: 'x', value: 1 }))
  assert.equal(ownerOf(p, '/Game/Mine'), 'me')
})

test('没等到回复不当成没做：占用、备份都留着，记录能撤回，以前删光了正好没东西可还原', async () => {
  const p = await project()
  const { ctx } = agent(p)
  await asset(p, '/Game/A')
  await ue(p, { set: () => undefined, 'asset.delete': () => undefined })
  await assert.rejects(runOp(ctx, 'set', { path: '/Game/B', prop: 'x', value: 1 }))
  assert.equal(ownerOf(p, '/Game/B'), 'me')
  await assert.rejects(runOp(ctx, 'asset.delete', { path: '/Game/A' }), /不知道有没有写进磁盘[^]*ue_undo/)
  const it = await last(p)
  assert.equal(it?.ok, false)
  assert.equal(it?.undo?.op, 'backup.restore')
  const m = await readBackup(String(it?.undo?.args.dir))
  assert.equal(m?.unsure, true)
  assert.ok(m?.files[0]?.copy)
})

test('明确没删成、文件也没动：备份删掉，不留一条「撤回」让人误会', async () => {
  const p = await project()
  const { ctx } = agent(p)
  await asset(p, '/Game/A')
  await ue(p, { 'asset.delete': { ok: false, error: '还被 2 个资源引用，没有删' } })
  await assert.rejects(runOp(ctx, 'asset.delete', { path: '/Game/A' }), /还被 2 个资源引用/)
  assert.equal(await backups(p), 0)
  assert.equal((await last(p))?.undo, undefined)
  assert.equal(ownerOf(p, '/Game/A'), undefined)
})

test('报了失败、文件其实已经删了（2.29 包没清干净）：说清楚，备份留着能还原', async () => {
  const p = await project()
  const { ctx } = agent(p)
  await asset(p, '/Game/A')
  const reply = { ok: false, error: '包没清干净', fileRemoved: true }
  await ue(p, { 'asset.delete': () => (rmSync(fileOf(p, '/Game/A')), reply) }, { bridge: '2.29.0' })
  await assert.rejects(runOp(ctx, 'asset.delete', { path: '/Game/A' }), /虽然报了失败，磁盘上的文件已经动过了/)
  assert.equal((await last(p))?.undo?.op, 'backup.restore')
})

/** 2.28 保存一批：写了 A，B 存不进去，只回一句错，不说 A 已经存了 */
async function partialSave(p: UeProject) {
  const { ctx } = agent(p)
  await asset(p, '/Game/A')
  await asset(p, '/Game/B')
  noteOwner(ctx, ['/Game/A', '/Game/B'])
  await ue(p, {
    'asset.dirty': dirty(p, '/Game/A', '/Game/B'),
    'asset.save': () => {
      writeFileSync(fileOf(p, '/Game/A'), '新的 A')
      return { ok: false, error: 'B 只读' }
    },
  })
  return assert.rejects(
    runOp(ctx, 'asset.save', { packages: ['/Game/A', '/Game/B'] }),
    /B 只读\n这几个已经存进磁盘了：\/Game\/A$/,
  )
}

test('2.28 存了一半报错：认出哪几个已经写了，能还原、放开占用', async () => {
  const p = await project()
  await partialSave(p)
  const dir = String((await last(p))?.undo?.args.dir)
  const m = await readBackup(dir)
  assert.deepEqual(
    m?.files.map((f) => f.package),
    ['/Game/A'],
  )
  assert.equal(await readFile(path.join(dir, m?.files[0]?.copy ?? ''), 'utf8'), '旧')
  assert.equal(ownerOf(p, '/Game/A'), undefined)
  assert.equal(ownerOf(p, '/Game/B'), 'me')
})

test('关掉备份时也认得出存了哪几个：只是没有东西可还原', async () => {
  const p = await project()
  Object.assign(c(), { config: () => ({ backupDays: 0 }) })
  await partialSave(p)
  assert.equal(ownerOf(p, '/Game/A'), undefined)
  assert.equal((await last(p))?.undo, undefined)
})

test('一批保存里只有删掉的 Actor 文件成了：照样算做了一部分，以前当成什么都没做', async () => {
  const p = await project()
  const { ctx } = agent(p)
  const actor = '/Game/__ExternalActors__/Maps/Town/0/AB/X'
  await asset(p, actor)
  await asset(p, '/Game/B')
  noteOwner(ctx, [actor, '/Game/B'])
  await ue(
    p,
    {
      'asset.dirty': dirty(p, actor, '/Game/B'),
      'asset.save': () => {
        rmSync(fileOf(p, actor))
        const removed = [fileOf(p, actor)]
        return { ok: false, error: 'B 只读', saved: [], savedPackages: [], removed, removedPackages: [actor] }
      },
    },
    { bridge: '2.29.0' },
  )
  await assert.rejects(runOp(ctx, 'asset.save', { packages: [actor, '/Game/B'] }), /B 只读/)
  assert.equal((await last(p))?.undo?.op, 'backup.restore')
  assert.equal(ownerOf(p, actor), undefined)
  assert.equal(ownerOf(p, '/Game/B'), 'me')
})

test('编译不算改过：以前编译一次你改了一半的蓝图，它就成了这个对话的，放弃时不问就丢', async () => {
  const p = await project()
  const { ctx } = agent(p)
  await ue(p, { 'bp.compile': { ok: true, compile: { status: 'ok' }, dirtied: ['/Game/Child'] } })
  await runOp(ctx, 'bp.compile', { path: '/Game/ByUser.ByUser' })
  assert.equal(ownerOf(p, '/Game/ByUser'), undefined)
  assert.equal(ownerOf(p, '/Game/Child'), 'me')
})

test('存另一个对话改到一半的：问你一次，拒绝就不发给 UE；以前编译那步直接报错，只有跳过编译才存得了', async () => {
  const p = await project()
  noteOwner(agent(p, 'child').ctx, ['/Game/A'])
  await asset(p, '/Game/A')
  const u = await ue(p, {
    'bp.compile': { ok: true, compile: { status: 'ok' } },
    'asset.dirty': dirty(p, '/Game/A'),
    'asset.save': { ok: true, saved: [fileOf(p, '/Game/A')] },
  })
  const no = agent(p, 'parent', false)
  await runOp(no.ctx, 'bp.compile', { path: '/Game/A' })
  await assert.rejects(runOp(no.ctx, 'asset.save', { packages: ['/Game/A'] }), /你拒绝了/)
  assert.equal(sent(u, 'asset.save'), 0)
  assert.equal(ownerOf(p, '/Game/A'), 'child')
  const yes = agent(p, 'parent')
  await runOp(yes.ctx, 'asset.save', { packages: ['/Game/A'] })
  assert.match(yes.asked[0]?.detail ?? '', /\/Game\/A\n.*可能只改到一半/)
  assert.equal(yes.asked.length, 1)
})

/** 批量作业：发起回作业号，结果文件里是每一步 */
function batchOf(p: UeProject, steps: object[]) {
  const report = path.join(p.root, 'report.json')
  return {
    set: () => {
      writeFileSync(report, JSON.stringify({ steps }))
      return { ok: true, job: 'uelink-1' }
    },
    'job.wait': {
      ok: true,
      id: 'uelink-1',
      status: 'done',
      total: steps.length,
      batch: { items: 2, failed: 0 },
      report,
    },
  }
}

const LAMPS = ['Lamp1', 'Lamp2'].map((x) => `/Game/Maps/Town.Town:PersistentLevel.${x}`)

test('批量改编辑器里打开的关卡：和单个一样过资源权限、记到这张图上，以前资源只读也照改', async () => {
  const p = await project()
  p.perms = { ...p.perms, asset: 'read' }
  const steps = LAMPS.map((x, item) => ({
    ...{ op: 'set', phase: 'apply', state: 'ok', item, args: { path: x } },
    result: { asset: true, dirtied: item ? [] : ['/Game/Maps/Town'] },
  }))
  const u = await ue(p, batchOf(p, steps), { bridge: '2.29.0' })
  const no = agent(p, 'me', false)
  await assert.rejects(runOp(no.ctx, 'set', { paths: LAMPS, prop: 'Intensity', value: 1 }), /你拒绝了/)
  assert.equal(sent(u, 'set'), 0)
  const yes = agent(p)
  await runOp(yes.ctx, 'set', { paths: LAMPS, prop: 'Intensity', value: 1 })
  assert.equal(yes.asked.length, 1)
  assert.equal(ownerOf(p, '/Game/Maps/Town'), 'me')
})

test('批量连带弄脏的（子蓝图）也记到这个对话名下：以前不写 packages 的保存只存父类、漏掉子类', async () => {
  const p = await project()
  const step = (item: number, path: string, state: string, dirtied: string[] = []) => ({
    ...{ op: 'set', phase: 'apply', state, item, args: { path } },
    result: { dirtied },
  })
  await ue(p, batchOf(p, [step(0, '/Game/P', 'ok', ['/Game/P', '/Game/Child']), step(1, '/Game/Bad', 'failed')]))
  await runOp(agent(p).ctx, 'set', { paths: ['/Game/P', '/Game/Bad'], prop: 'HP', value: 1 })
  assert.equal(ownerOf(p, '/Game/Child'), 'me')
  // 没改成的放开
  assert.equal(ownerOf(p, '/Game/Bad'), undefined)
})

test('批量占用一次问清：几百个资源以前逐个问 UE，还没发出去就要等几分钟', async () => {
  const p = await project()
  const paths = ['/Game/A', '/Game/B', '/Game/C']
  noteOwner(agent(p, 'other').ctx, ['/Game/A', '/Game/B'])
  const u = await ue(p, { 'asset.dirty': dirty(p, '/Game/A', '/Game/B') })
  await assert.rejects(
    runOp(agent(p).ctx, 'set', { paths, prop: 'x', value: 1 }),
    /\/Game\/A、\/Game\/B 正被另一个对话修改/,
  )
  assert.equal(sent(u, 'asset.dirty'), 1)
  assert.equal(sent(u, 'set'), 0)
  // 一个都不占：占了 C 的话，C 会一直挂在这个对话名下
  assert.equal(ownerOf(p, '/Game/C'), undefined)
})

test('2.28 放 Actor 不报关卡、世界分区的 Actor 包：都记上，不然存盘时说「不是这个对话改的」', async () => {
  const p = await project()
  const { ctx } = agent(p)
  const actor = '/Game/__ExternalActors__/Maps/Town/0/AB/X'
  let done = false
  await ue(p, {
    'asset.dirty': () => (done ? dirty(p, '/Game/ByUser', actor) : dirty(p, '/Game/ByUser')),
    'editor.spawn': () => {
      done = true
      return { ok: true, actor: { path: LAMPS[0], level: '/Game/Maps/Town' }, tx: 'T' }
    },
  })
  await runOp(ctx, 'editor.spawn', { class: 'PointLight' })
  assert.equal(ownerOf(p, actor), 'me')
  assert.equal(ownerOf(p, '/Game/Maps/Town'), 'me')
  // 本来就脏的是别人改的，不能算进来
  assert.equal(ownerOf(p, '/Game/ByUser'), undefined)
})

test('2.28 改蓝图、演练的结果都带提醒：说明里写的「会断线就失败」在这一版不成立', async () => {
  const p = await project()
  await ue(p, { 'bp.edit': { ok: true, results: [] } })
  const ops = [{ op: 'connect', from: 'a.then', to: 'b.exec' }]
  for (const dryRun of [true, false])
    assert.match(
      String((await runOp(agent(p).ctx, 'bp.edit', { path: '/Game/A', ops, dryRun })).note),
      /没报错不等于没断/,
    )
})

test('编辑器关了、后台编辑器和游戏都开着：资源操作发给后台编辑器，点名游戏的照旧发给游戏', async () => {
  const p = await project()
  const reply = { props: { ok: true, props: [] }, 'bp.outline': { ok: true } }
  const [a, b] = [fakeProcess(), fakeProcess()]
  const bg = await ue(p, reply, { kind: 'background', pid: a.pid })
  const game = await ue(p, reply, { kind: 'game', pid: b.pid })
  const { ctx } = agent(p)
  // 网页存着上次选的「编辑器」，以前报「没有找到目标实例 editor」
  await runOp({ ...ctx, target: { instance: 'editor' } }, 'props', { path: '/Game/A' })
  // 没指定时以前发给游戏，得到「这个进程不支持 bp.outline」
  await runOp(ctx, 'bp.outline', { path: '/Game/A' })
  assert.equal(sent(bg, 'props') + sent(bg, 'bp.outline'), 2)
  await runOp({ ...ctx, target: { instance: 'game' } }, 'props', { path: '/Game/A' })
  assert.equal(sent(game, 'props'), 1)
})

test('两个对话同时改同一个包：只让一个进去。以前改完之前包还不脏，互相查不到，都占住、互相覆盖', async () => {
  const p = await project()
  const u = await ue(p, { set: { ok: true, dirtied: ['/Game/A'] } })
  const set = { path: '/Game/A', prop: 'x', value: 1 }
  const both = await Promise.allSettled(['one', 'two'].map((id) => runOp(agent(p, id).ctx, 'set', set)))
  const no = both.filter((r) => r.status === 'rejected')
  assert.equal(no.length, 1)
  assert.match(String(no[0].reason), /正被另一个对话修改/)
  assert.equal(sent(u, 'set'), 1)
})

test('批量还在 UE 里跑：别的对话先不能改里面还没轮到的，做完就能改；以前包还不脏就放进去了', async () => {
  const p = await project()
  let running = true
  const step = { op: 'set', phase: 'apply', state: 'ok', item: 0, args: { path: '/Game/A' }, result: {} }
  const reply = batchOf(p, [step])
  await ue(p, { ...reply, 'job.wait': () => (running ? { ok: true, status: 'running' } : reply['job.wait']) })
  const first = await runOp(agent(p, 'one').ctx, 'set', { paths: ['/Game/A', '/Game/B'], prop: 'x', value: 1 })
  const two = () => runOp(agent(p, 'two').ctx, 'bp.edit', { path: '/Game/B', ops: [] })
  await assert.rejects(two(), /\/Game\/B 正被另一个对话修改/)
  running = false
  await resumeJob(p.id, String(first.job))
  assert.doesNotMatch(String(await two().catch((e: Error) => e.message)), /正被另一个对话修改/)
})

test('别的对话的批量正改到它：先不撤回保存，磁盘也不动；以前换了文件重新加载，夹在中间的改动没了', async () => {
  const p = await project()
  const { ctx } = agent(p, 'one')
  await asset(p, '/Game/A')
  let running = true
  const reply = batchOf(p, [])
  const ops = {
    ...reply,
    'job.wait': () => (running ? { ok: true, status: 'running' } : reply['job.wait']),
    'editor.map': { ok: true, package: '/Game/Maps/Other', dirty: [] },
    'asset.revert': { ok: true, reverted: ['/Game/A'] },
    'asset.save': () => {
      writeFileSync(fileOf(p, '/Game/A'), '新')
      return { ok: true, saved: [fileOf(p, '/Game/A')], savedPackages: ['/Game/A'] }
    },
  }
  await ue(p, ops, { bridge: '2.29.0' })
  const { history } = await runOp(ctx, 'asset.save', { packages: ['/Game/A'] })
  const job = await runOp(agent(p, 'two').ctx, 'set', { paths: ['/Game/A'], prop: 'x', value: 1 })
  await assert.rejects(undo(ctx, String(history)), /\/Game\/A 正被另一个对话修改/)
  assert.equal(await readFile(fileOf(p, '/Game/A'), 'utf8'), '新')
  running = false
  await resumeJob(p.id, String(job.job))
  await undo(ctx, String(history))
  assert.equal(await readFile(fileOf(p, '/Game/A'), 'utf8'), '旧')
})

test('没改成要放开时，中途被别的对话记走的不动：以前一起删掉，那边改过的从此没有主', async () => {
  const p = await project()
  await ue(p, {
    set: () => {
      noteOwner(agent(p, 'python').ctx, ['/Game/A'])
      return { ok: false, error: '没有这个属性' }
    },
  })
  await assert.rejects(runOp(agent(p).ctx, 'set', { path: '/Game/A', prop: 'x', value: 1 }))
  assert.equal(ownerOf(p, '/Game/A'), 'python')
})

test('没改成、但连带弄脏了别的包：点名要改的那个照样放开，弄脏的记下来', async () => {
  const p = await project()
  await ue(p, { 'bp.edit': { ok: false, error: '第 1 步失败', dirtied: ['/Game/Child'] } })
  await assert.rejects(runOp(agent(p).ctx, 'bp.edit', { path: '/Game/ByUser', ops: [] }), /第 1 步失败/)
  assert.equal(ownerOf(p, '/Game/ByUser'), undefined)
  assert.equal(ownerOf(p, '/Game/Child'), 'me')
})

test('蓝图演练取消后还脏着的（2.29 报出来）记到这个对话名下：以前收尾时没人提醒', async () => {
  const p = await project()
  await ue(p, { 'bp.edit': { ok: true, dirtied: ['/Game/Child'] } }, { bridge: '2.29.0' })
  await runOp(agent(p).ctx, 'bp.edit', { path: '/Game/A', ops: [], dryRun: true })
  assert.equal(ownerOf(p, '/Game/Child'), 'me')
  assert.equal(ownerOf(p, '/Game/A'), undefined)
})

/** 你在网页上改过、Agent 又改了的 A，和只有 Agent 改过的 B；UE 把网页的改动也算成面板改的，不标 othersEdited */
async function shared(bridge: string) {
  const p = await project()
  for (const x of ['/Game/A', '/Game/B']) await asset(p, x)
  const left = new Set(['/Game/A', '/Game/B'])
  const u = await ue(
    p,
    {
      set: { ok: true },
      'asset.dirty': () => dirty(p, ...left),
      'asset.save': (_: string, a: Record<string, unknown>) => {
        const packages = a.packages as string[]
        packages.forEach((x) => left.delete(x))
        return { ok: true, saved: packages.map((x) => fileOf(p, x)), savedPackages: packages }
      },
      'asset.revert': (_: string, a: Record<string, unknown>) => ({ ok: true, reverted: a.packages }),
    },
    { bridge },
  )
  const set = (path: string) => ({ path, prop: 'x', value: 1 })
  await runOp(userCtx(p), 'set', set('/Game/A'))
  const me = agent(p)
  for (const x of ['/Game/A', '/Game/B']) await runOp(me.ctx, 'set', set(x))
  return { p, u, left, ...me, set }
}

test('你在网页上也改过的：Agent 放弃它先问你。以前算它自己的，2.29 也不拦，你改的一句不问就没了', async () => {
  const { p, u, ctx, asked } = await shared('2.29.0')
  const r = await revertPackages(ctx, {})
  // 不写 packages：只放弃分得清的，另一个列出来
  assert.deepEqual(u.calls.find((x) => x.op === 'asset.revert')?.args.packages, ['/Game/B'])
  assert.deepEqual(r.mixed, ['/Game/A'])
  assert.equal(asked.length, 0)
  await assert.rejects(revertPackages(agent(p, 'me', false).ctx, { packages: ['/Game/A'] }), /你拒绝了/)
  assert.equal(sent(u, 'asset.revert'), 1)
  await revertPackages(ctx, { packages: ['/Game/A'] })
  assert.equal(asked.length, 1)
  assert.equal(userEdited(p, '/Game/A'), false)
})

test('保存同理：不写 packages 时你也改过的不顺手存掉，点名要存先问，存完不再记着', async () => {
  for (const bridge of ['2.28.0', '2.29.0']) {
    const { p, u, ctx, asked } = await shared(bridge)
    const s = await scopeOf(ctx, undefined, '保存')
    assert.deepEqual(s, { packages: ['/Game/B'], others: [], mixed: ['/Game/A'] }, bridge)
    await savePackages(ctx, s.packages, { compile: false })
    assert.equal(asked.length, 0)
    // 只剩这一个时不能说「没有没保存的」，要说怎么办
    await assert.rejects(scopeOf(ctx, undefined, '保存'), /\/Game\/A\n.*packages 里写明/)
    await assert.rejects(savePackages(agent(p, 'me', false).ctx, ['/Game/A'], { compile: false }), /你拒绝了/)
    assert.equal(sent(u, 'asset.save'), 1)
    await savePackages(ctx, ['/Game/A'], { compile: false })
    assert.equal(asked.length, 1)
    assert.equal(userEdited(p, '/Game/A'), false)
  }
})

test('你改完在编辑器里自己存了：Agent 再改它不算混着你的，不多问一次', async () => {
  const { p, left, ctx, set } = await shared('2.29.0')
  left.delete('/Game/A')
  await runOp(ctx, 'set', set('/Game/A'))
  assert.equal(userEdited(p, '/Game/A'), false)
})

test('2.29 说里面有你在编辑器里手动改的：保存前先问，以前连你改了一半的一起写盘、进变更列表，没有提示', async () => {
  const p = await project()
  await asset(p, '/Game/A')
  const { ctx, asked } = agent(p)
  noteOwner(ctx, ['/Game/A'])
  const items = [{ package: '/Game/A', file: fileOf(p, '/Game/A'), othersEdited: true }]
  const save = { ok: true, saved: [fileOf(p, '/Game/A')], savedPackages: ['/Game/A'] }
  const u = await ue(p, { 'asset.dirty': { ok: true, items }, 'asset.save': save }, { bridge: '2.29.0' })
  await assert.rejects(scopeOf(ctx, undefined, '保存'), /里面还有用户手动改的/)
  await savePackages(ctx, ['/Game/A'], { compile: false })
  assert.match(asked[0]?.title ?? '', /有你手动改的/)
  // 你在网页上自己点保存的不问
  await savePackages(userCtx(p), ['/Game/A'], { compile: false })
  assert.equal(asked.length, 1)
  assert.equal(sent(u, 'asset.save'), 2)
})

test('改名写到一半报失败（2.29）：告诉 Agent 哪些文件已经写了，它只看得到报错那句话', async () => {
  const p = await project()
  await asset(p, '/Game/A')
  await asset(p, '/Game/B', '新')
  const written = [fileOf(p, '/Game/B')]
  await ue(p, { 'asset.rename': { ok: false, error: '旧文件删不掉', written } }, { bridge: '2.29.0' })
  await assert.rejects(
    runOp(agent(p).ctx, 'asset.rename', { path: '/Game/A', to: '/Game/B' }),
    /旧文件删不掉\n这几个已经存进磁盘了：Content.B\.uasset/,
  )
})

test('删除、改名里面有你手动改了没保存的：先问你，拒绝就不发给 UE。以前直接删，撤回也只有上次存盘的样子', async () => {
  const p = await project()
  const actor = '/Game/__ExternalActors__/Maps/Town/0/AB/X'
  for (const x of ['/Game/A', '/Game/Maps/Town']) await asset(p, x)
  const items = ['/Game/A', actor].map((x) => ({ package: x, file: fileOf(p, x), othersEdited: true }))
  const no = { ok: false, error: '到 UE 了' }
  const u = await ue(
    p,
    { 'asset.dirty': { ok: true, items }, 'asset.delete': no, 'asset.rename': no },
    { bridge: '2.29.0' },
  )
  const me = agent(p, 'me', false)
  await assert.rejects(runOp(me.ctx, 'asset.delete', { path: '/Game/A' }), /你拒绝了/)
  // 改名会把改了一半的存进去；地图里单个 Actor 的改动在它自己的包里
  await assert.rejects(runOp(me.ctx, 'asset.rename', { path: '/Game/Maps/Town', to: '/Game/Maps/City' }), /你拒绝了/)
  assert.match(me.asked[0].detail, /\/Game\/A\n.*找不回来/)
  assert.match(me.asked[1].detail, /AB\/X\n.*一起存进去/)
  assert.equal(sent(u, 'asset.delete') + sent(u, 'asset.rename'), 0)
  assert.equal(ownerOf(p, '/Game/A'), undefined)
  await assert.rejects(runOp(agent(p).ctx, 'asset.delete', { path: '/Game/A' }), /到 UE 了/)
  // 你自己在网页上删的不问
  await assert.rejects(runOp(userCtx(p), 'asset.delete', { path: '/Game/A' }), /到 UE 了/)
})
