// 撤回保存 / 删除、还原到某一版：编辑器开着时要么全部换好，要么磁盘和原来一样并说清原因。
// 用法（在仓库根）：node scripts/test.mjs ue server/safety/restore.test.ts（要 .panel：还原到某一版从 git 取文件）
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { after, test } from 'node:test'
import type { PluginConfirm } from '../../../sdk/server.ts'
import { undo } from '../actions.ts'
import { restoreAsset } from '../asset-diff/restore.ts'
import { readHistory, record } from '../history.ts'
import type { OpCtx } from '../ops.ts'
import { cleanupFakes, fakeProject, fakeUe, userCtx, type Reply } from '../test-kit/fake-ue.ts'
import type { UeProject } from '../types.ts'
import { backupBefore, sealBackup } from './backup.ts'
import { savePackages } from './save.ts'
import { RESTORE_OP } from './touched.ts'

after(cleanupFakes)

const read = (f: string) => readFile(f, 'utf8')
const fileOf = (p: UeProject, pkg: string, ext = '.uasset') =>
  path.join(p.root, 'Content', ...pkg.slice('/Game/'.length).split('/')) + ext
const put = async (f: string, text: string) => {
  await mkdir(path.dirname(f), { recursive: true })
  await writeFile(f, text)
}

/** 每个包存过一次（磁盘上是「新」，备份里是「旧」），返回那条操作记录的编号 */
async function saved(p: UeProject, files: Record<string, string>, why: 'save' | 'delete' = 'save') {
  const list = Object.entries(files).map(([pkg, file]) => ({ package: pkg, file }))
  for (const f of list) await put(f.file, '旧')
  const b = await backupBefore(p, why, list)
  for (const f of list) await writeFile(f.file, '新')
  await sealBackup(b.dir!, () => true)
  const it = await record(p.id, {
    actor: { kind: 'user' },
    op: 'asset.save',
    summary: '',
    ok: true,
    undo: { op: RESTORE_OP, args: { dir: b.dir } },
  })
  return it.id
}

/** 空闲的编辑器：没有没保存的、没在 PIE；要特别回的由 over 给 */
const idle =
  (over: Reply = () => undefined): Reply =>
  (op, args) =>
    over(op, args) ??
    {
      info: { ok: true, worlds: [] },
      'asset.dirty': { ok: true, items: [] },
      'asset.describe': { ok: true, dirty: false },
      'editor.map': { ok: true, package: '/Game/Maps/Other', pie: false, dirty: [], dirtyCount: 0 },
      'asset.revert': { ok: true, reverted: args.packages ?? [] },
    }[op]

const A = '/Game/A'
const B = '/Game/B'

test('正在 PIE 时撤回保存：一个文件都不动，停掉 PIE 后同一条还能撤', async () => {
  const p = await fakeProject()
  let pie = true
  const ue = await fakeUe(p, {
    reply: idle((op) => (op === 'info' ? { ok: true, worlds: pie ? [{ id: 'w', type: 'PIE' }] : [] } : undefined)),
  })
  const file = fileOf(p, A)
  const id = await saved(p, { [A]: file })
  await assert.rejects(undo(userCtx(p), id), /没有还原，磁盘上的文件没动：正在 PIE/)
  assert.equal(await read(file), '新')
  assert.ok(!ue.calls.some((c) => c.op === 'asset.revert'))
  pie = false
  await undo(userCtx(p), id)
  assert.equal(await read(file), '旧')
})

test('编辑器不肯重新加载：磁盘换回来、说没有还原，已经加载成另一版的再加载一次', async () => {
  const p = await fakeProject()
  let refuse = true
  const ue = await fakeUe(p, {
    reply: idle((op) =>
      op === 'asset.revert' && refuse
        ? ((refuse = false), { ok: false, error: '你正在拖动 Actor', reverted: [A], failed: [B] })
        : undefined,
    ),
  })
  const files = { [A]: fileOf(p, A), [B]: fileOf(p, B) }
  const id = await saved(p, files)
  await assert.rejects(
    undo(userCtx(p), id),
    /没有还原：编辑器不肯重新加载，你正在拖动 Actor[\s\S]*磁盘上的文件和原来一样/,
  )
  for (const f of Object.values(files)) assert.equal(await read(f), '新')
  // 只有 A 已经按旧文件加载了：不再加载一次的话，内存里是旧的、磁盘上是新的
  const sent = ue.calls.filter((c) => c.op === 'asset.revert').map((c) => c.args.packages)
  assert.deepEqual(sent, [[A, B], [A]])
  // 临时文件、还原前留的底都不剩
  assert.deepEqual((await readdir(path.join(p.root, 'Content'))).sort(), ['A.uasset', 'B.uasset'])
  assert.equal((await readdir(path.join(p.root, 'Saved', 'UELink', 'Backup'))).length, 1)
  await undo(userCtx(p), id)
  assert.equal(await read(files[A]), '旧')
})

test('没等到编辑器重新加载的回复：磁盘留在还原后的样子，说清楚别再存，还能换回来', async () => {
  const p = await fakeProject()
  let lost = false
  // 收到了却断开连接：做没做不知道
  await fakeUe(p, { reply: (op, a) => (op === 'asset.revert' ? void (lost = true) : idle()(op, a)) })
  const file = fileOf(p, A)
  const id = await saved(p, { [A]: file })
  const r = (await undo(userCtx(p), id)) as { reloadError?: string }
  assert.ok(lost)
  assert.match(r.reloadError ?? '', /磁盘上已经还原，但没等到编辑器重新加载的回复/)
  assert.equal(await read(file), '旧')
  const [old, again] = await readHistory(p.id)
  assert.ok(old.undone)
  assert.match(again.summary, /重启编辑器之前不要再保存/)
  assert.equal(again.undo?.op, RESTORE_OP)
})

test('世界分区的图正开着：不动磁盘；开着别的图时换好，单个 Actor 的包不发给编辑器（它一律不肯）', async () => {
  const p = await fakeProject()
  const map = '/Game/Maps/Town'
  const actor = '/Game/__ExternalActors__/Maps/Town/0/AB/X'
  let open = map
  const ue = await fakeUe(p, {
    reply: idle((op) =>
      op === 'editor.map' ? { ok: true, package: open, pie: false, dirty: [], dirtyCount: 0 } : undefined,
    ),
  })
  const files = { [map]: fileOf(p, map, '.umap'), [actor]: fileOf(p, actor) }
  const id = await saved(p, files)
  await assert.rejects(undo(userCtx(p), id), /磁盘上的文件没动：\/Game\/Maps\/Town 正在编辑器里开着/)
  for (const f of Object.values(files)) assert.equal(await read(f), '新')
  open = '/Game/Maps/Other'
  await undo(userCtx(p), id)
  for (const f of Object.values(files)) assert.equal(await read(f), '旧')
  assert.deepEqual(
    ue.calls.filter((c) => c.op === 'asset.revert').map((c) => c.args.packages),
    [[map]],
  )
})

test('旧 UELink 的 asset.dirty 不列用户手动改的：还原前逐个问，有没保存的就不动', async () => {
  const p = await fakeProject()
  const ue = await fakeUe(p, {
    bridge: '2.28.0',
    reply: idle((op) => (op === 'asset.describe' ? { ok: true, dirty: true } : undefined)),
  })
  const file = fileOf(p, A)
  const id = await saved(p, { [A]: file })
  await assert.rejects(undo(userCtx(p), id), /又有没保存的改动，还原会丢掉它们：\/Game\/A/)
  assert.equal(await read(file), '新')
  assert.ok(!ue.calls.some((c) => c.op === 'asset.revert'))
})

test('Agent 撤回也写盘：按保存 / 删除那一档先问你，拒绝了磁盘不动；撤不成的不白问', async () => {
  const p = await fakeProject()
  p.perms = { ...p.perms, asset: 'ask', struct: 'ask' }
  const asked: PluginConfirm[] = []
  let allow = false
  const agent: OpCtx = {
    project: p,
    actor: { kind: 'agent', taskId: 't1' } as OpCtx['actor'],
    confirm: async (req) => (asked.push(req), { allow, message: '' }),
  }
  const file = fileOf(p, A)
  const id = await saved(p, { [A]: file })
  await assert.rejects(undo(agent, id), /你拒绝了/)
  assert.equal(await read(file), '新')
  allow = true
  await undo(agent, id)
  assert.equal(await read(file), '旧')
  const del = await saved(p, { [B]: fileOf(p, B) }, 'delete')
  await undo(agent, del)
  assert.deepEqual(
    asked.map((x) => [x.rule, x.title]),
    [
      ['save', 'Agent 要撤回一次写盘，把磁盘上的文件换回之前的样子'],
      ['save', 'Agent 要撤回一次写盘，把磁盘上的文件换回之前的样子'],
      ['delete', 'Agent 要撤回一次删除，把文件放回磁盘'],
    ],
  )
  assert.match(asked[0].detail ?? '', /\/Game\/A/)
  // 之后又变过、反正撤不成的：先报原因，不弹卡
  const stale = await saved(p, { [A]: file })
  await writeFile(file, '别人又改了')
  await assert.rejects(undo(agent, stale), /又变过/)
  assert.equal(asked.length, 3)
})

test('放进关卡又删掉、从没存过盘的 Actor：没有文件可写也是存好了；真的一个都没动才报错', async () => {
  const p = await fakeProject()
  let res: Record<string, unknown> = { ok: true, saved: [], removed: [], removedPackages: ['/Game/X'] }
  await fakeUe(p, { reply: idle((op) => (op === 'asset.save' ? res : undefined)) })
  assert.equal((await savePackages(userCtx(p), ['/Game/X'], { compile: false })).state, 'saved')
  res = { ok: true, saved: [], removed: [], removedPackages: [] }
  await assert.rejects(savePackages(userCtx(p), ['/Game/X'], { compile: false }), /一个文件都没有写/)
})

test('还原到某一版：编辑器不肯就换回来；成了的记一条，本机没提交的内容还能换回来', async () => {
  const p = await fakeProject()
  const file = fileOf(p, A)
  const git = (...a: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: p.root, stdio: 'ignore' })
  await put(file, '提交过的')
  git('init')
  git('add', '-A', 'Content')
  git('commit', '-m', 'x')
  await writeFile(file, '本机存过、没提交')
  let dirty = true
  let refuse = true
  await fakeUe(p, {
    reply: idle((op) => {
      if (op === 'asset.dirty') return { ok: true, items: dirty ? [{ package: A }] : [] }
      return op === 'asset.revert' && refuse ? { ok: false, error: '拖动中', reverted: [], failed: [A] } : undefined
    }),
  })
  assert.deepEqual(await restoreAsset(p, A, 'HEAD', false), { dirty: true })
  await assert.rejects(restoreAsset(p, A, 'HEAD', true), /没有还原/)
  assert.equal(await read(file), '本机存过、没提交')
  assert.deepEqual(await readHistory(p.id), [])
  dirty = refuse = false
  assert.deepEqual(await restoreAsset(p, A, 'HEAD', false), { restored: 'Content/A.uasset', reloaded: true })
  assert.equal(await read(file), '提交过的')
  const [it] = await readHistory(p.id)
  await undo(userCtx(p), it.id)
  assert.equal(await read(file), '本机存过、没提交')
})
