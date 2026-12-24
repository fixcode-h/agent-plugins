// 保存、删除、改名、修重定向器：P4 里的签出和登记、写盘前的备份。编辑器和 p4 都是假的，签出规则是面板真的那一份。
// 用法（在仓库根）：node scripts/test.mjs ue server/safety/p4-flow.test.ts（要 .panel）
import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { after, test } from 'node:test'
import { undo } from '../actions.ts'
import { fixRedirectors } from '../editor-tools/redirectors.ts'
import { readHistory } from '../history.ts'
import { runOp } from '../ops.ts'
import { p4EditFiles } from '../p4-checkout.ts'
import { c, setCtx } from '../util.ts'
import { FAKE_P4, fakeP4 } from '../test-kit/fake-p4.ts'
import { cleanupFakes, fakeProject, fakeUe, userCtx, type Reply } from '../test-kit/fake-ue.ts'
import type { UeProject } from '../types.ts'

const p4 = fakeP4()
after(cleanupFakes)

const MAP = '/Game/Maps/Town'
const ACTORS = ['0/AB/X', '1/CD/Y'].map((x) => `/Game/__ExternalActors__/Maps/Town/${x}`)
const at = (p: UeProject, pkg: string) =>
  path.join(p.root, 'Content', ...pkg.slice('/Game/'.length).split('/')) +
  (pkg.includes('/Maps/Town') && !pkg.includes('__') ? '.umap' : '.uasset')
const read = (f: string) => readFileSync(f, 'utf8')
const ro = (f: string) => !(statSync(f).mode & 0o200)

/** on 回它：收到了请求却断开，做没做不知道 */
const LOST = Symbol('lost')

/** 库里有这几个包、都没签出；编辑器按 on 做事，没给的按空闲、没有没保存的回 */
async function setup(packages: string[], on: Reply, bridge = '2.29.0') {
  const p = await fakeProject()
  p.vcs = 'p4'
  writeFileSync(path.join(p.root, '.p4config'), 'P4CLIENT=ws\n')
  p4.use(p.root)
  const files = packages.map((x) => at(p, x))
  for (const f of files) p4.submitted(f, `库里的 ${path.basename(f)}`)
  const ue = await fakeUe(p, {
    bridge,
    reply: (op, args) => {
      const r = on(op, args)
      if (r === LOST) return undefined
      return (
        r ??
        {
          info: { ok: true, worlds: [] },
          'asset.dirty': { ok: true, items: [] },
          'editor.map': { ok: true, package: '/Game/Maps/Other', dirty: [] },
          'asset.revert': { ok: true, reverted: args.packages },
        }[op]
      )
    },
  })
  return { p, ue, files }
}
const del = (f: string) => rmSync(f, { force: true })

test('删掉世界分区的图：引擎连它的 Actor 文件一起删，全都备份、登记删除，撤回全放回来', FAKE_P4, async () => {
  const s = await setup([MAP, ...ACTORS], (op, args) => {
    if (op !== 'asset.delete') return undefined
    // 没签出的是只读的，引擎删不掉
    if (!args.dryRun) for (const f of s.files) if (!ro(f)) del(f)
    return { ok: true, readOnlyFiles: [] }
  })
  const r = await runOp(userCtx(s.p), 'asset.delete', { path: MAP })
  assert.deepEqual(s.files.filter(existsSync), [])
  assert.deepEqual(p4.opened(), { 'Town.umap': 'delete', 'X.uasset': 'delete', 'Y.uasset': 'delete' })
  await undo(userCtx(s.p), String(r.history))
  assert.deepEqual(
    s.files.map((f) => read(f)),
    ['Town.umap', 'X.uasset', 'Y.uasset'].map((n) => `库里的 ${n}`),
  )
  // 放回来的不能还标着删除，不然一提交就真没了
  assert.ok(!Object.values(p4.opened()).includes('delete'))
})

test('图和 Actor 没备份全：不给撤回，免得放回来一张缺 Actor 的图还说还原成功', FAKE_P4, async () => {
  const s = await setup([MAP, ...ACTORS], (op, args) => {
    if (op !== 'asset.delete') return undefined
    if (!args.dryRun) s.files.forEach(del)
    return { ok: true }
  })
  setCtx({ ...c(), config: () => ({ backupMaxMB: 1 }) })
  chmodSync(s.files[2], 0o644)
  writeFileSync(s.files[2], Buffer.alloc(2 * 1024 * 1024))
  const r = await runOp(userCtx(s.p), 'asset.delete', { path: MAP })
  assert.match(String(r.backupNote), /\/Game\/Maps\/Town 连同它的 Actor 文件.*不能撤回/)
  const [it] = await readHistory(s.p.id)
  assert.equal(it.undo, undefined)
})

test('世界分区的图改名：旧的 Actor 文件登记删除，新名字的登记新增', FAKE_P4, async () => {
  const to = '/Game/Maps/City'
  const moved = '/Game/__ExternalActors__/Maps/City/0/EF/Z'
  const s = await setup([MAP, ACTORS[0]], (op, args) => {
    if (op !== 'asset.rename') return undefined
    if (!args.dryRun) {
      const [map, actor] = s.files
      renameSync(map, map.replace('Town', 'City'))
      mkdirSync(path.dirname(at(s.p, moved)), { recursive: true })
      renameSync(actor, at(s.p, moved))
    }
    return { ok: true }
  })
  await runOp(userCtx(s.p), 'asset.rename', { path: MAP, to })
  assert.deepEqual(p4.opened(), {
    'Town.umap': 'move/delete',
    'City.umap': 'move/add',
    'X.uasset': 'delete',
    'Z.uasset': 'add',
  })
})

test('UE 明确说删不了：一点没动就退掉签出；其实删掉了的照样登记、能撤回', FAKE_P4, async () => {
  let really = false
  const s = await setup(['/Game/A'], (op, args) => {
    if (op !== 'asset.delete') return undefined
    if (args.dryRun) return { ok: true }
    if (really) del(s.files[0])
    return { ok: false, error: '包没清干净' }
  })
  await assert.rejects(runOp(userCtx(s.p), 'asset.delete', { path: '/Game/A' }), /包没清干净/)
  assert.deepEqual(p4.opened(), {})
  really = true
  await assert.rejects(runOp(userCtx(s.p), 'asset.delete', { path: '/Game/A' }), /磁盘上的文件已经动过了/)
  assert.deepEqual(p4.opened(), { 'A.uasset': 'delete' })
  const it = (await readHistory(s.p.id)).at(-1)!
  assert.equal(it.ok, false)
  await undo(userCtx(s.p), it.id)
  assert.equal(read(s.files[0]), '库里的 A.uasset')
})

test('删除没等到回复：签出和备份都留着，UE 过一会儿真删了也能撤回', FAKE_P4, async () => {
  const s = await setup(['/Game/A'], (op, args) =>
    op === 'asset.delete' ? (args.dryRun ? { ok: true } : LOST) : undefined,
  )
  await assert.rejects(runOp(userCtx(s.p), 'asset.delete', { path: '/Game/A' }), /不知道有没有写进磁盘/)
  assert.deepEqual(p4.opened(), { 'A.uasset': 'edit' })
  del(s.files[0])
  const it = (await readHistory(s.p.id)).at(-1)!
  await undo(userCtx(s.p), it.id)
  assert.equal(read(s.files[0]), '库里的 A.uasset')
})

test('保存时引擎删掉的 Actor 文件：撤回保存要一起放回来', FAKE_P4, async () => {
  const s = await setup([MAP, ACTORS[0]], (op) => {
    if (op !== 'asset.save') return undefined
    writeFileSync(s.files[0], '新')
    del(s.files[1])
    return { ok: true, saved: [s.files[0]], savedPackages: [MAP], removed: [s.files[1]], removedPackages: [ACTORS[0]] }
  })
  const r = await runOp(userCtx(s.p), 'asset.save', { packages: [MAP, ACTORS[0]] })
  assert.deepEqual(p4.opened(), { 'Town.umap': 'edit', 'X.uasset': 'delete' })
  await undo(userCtx(s.p), String(r.history))
  assert.deepEqual(s.files.map(read), ['库里的 Town.umap', '库里的 X.uasset'])
})

test('撤回时编辑器不肯重新加载：这次签出的退回去，变更列表里不留没改动的', FAKE_P4, async () => {
  const s = await setup(['/Game/A'], (op) => {
    if (op === 'asset.save') {
      writeFileSync(s.files[0], '新')
      return { ok: true, saved: s.files, savedPackages: ['/Game/A'] }
    }
    return op === 'asset.revert' ? { ok: false, error: '拖动中', reverted: [], failed: ['/Game/A'] } : undefined
  })
  const r = await runOp(userCtx(s.p), 'asset.save', { packages: ['/Game/A'] })
  // 存完提交过了，文件又是只读的、没有打开着的
  p4.use(s.p.root)
  p4.submitted(s.files[0], '新')
  await assert.rejects(undo(userCtx(s.p), String(r.history)), /没有还原：编辑器不肯重新加载/)
  assert.equal(read(s.files[0]), '新')
  assert.deepEqual(p4.opened(), {})
})

test('修重定向器：UE 拒绝时签出全退回去，没等到回复时留着并列出来', FAKE_P4, async () => {
  let answer: unknown = { ok: false, error: '正在 PIE' }
  const s = await setup(['/Game/Old', '/Game/User'], (op, args) => {
    if (op !== 'asset.redirectors') return undefined
    if (args.fix) return answer
    const [file, ref] = s.files
    const referencers = [{ package: '/Game/User', file: ref, readOnly: true }]
    return {
      ok: true,
      total: 1,
      items: [{ path: '/Game/Old', package: '/Game/Old', file, readOnly: true, referencers }],
    }
  })
  await assert.rejects(fixRedirectors(userCtx(s.p), '/Game'), /正在 PIE/)
  assert.deepEqual(p4.opened(), {})
  answer = LOST
  await assert.rejects(fixRedirectors(userCtx(s.p), '/Game'), /这 2 个签出的文件留在 P4 默认变更列表里.*Old\.uasset/)
  assert.deepEqual(p4.opened(), { 'Old.uasset': 'edit', 'User.uasset': 'edit' })
})

test('一张图有几百个 Actor 文件：分批签出（Windows 命令行放不下），有一批不成就全退回去', FAKE_P4, async () => {
  const many = Array.from({ length: 230 }, (_, i) => `/Game/__ExternalActors__/Maps/Town/0/${i}`)
  const s = await setup([MAP, ...many], (op, args) => {
    if (op !== 'asset.delete') return undefined
    if (!args.dryRun) s.files.forEach(del)
    return { ok: true }
  })
  // 库里没有的那个在最后一批
  assert.match((await p4EditFiles(s.p.root, [...s.files, at(s.p, '/Game/NotInDepot')])) ?? '', /not on client/)
  assert.deepEqual(p4.opened(), {})
  await runOp(userCtx(s.p), 'asset.delete', { path: MAP })
  assert.equal(Object.values(p4.opened()).filter((x) => x === 'delete').length, 231)
  assert.ok(p4.longest() < 120)
})

test(
  '跳过演练的一批删除里有一个被引用着：别的照样签出、备份、能撤回；以前整批都不签出也不备份，删了找不回来',
  FAKE_P4,
  async () => {
    const s = await setup(['/Game/Used', '/Game/Free'], (op, args) => {
      const steps = ['/Game/Used', '/Game/Free'].map((x, item) => ({
        ...{ op: 'asset.delete', phase: args.dryRun ? 'dryRun' : 'apply', item, args: { path: x } },
        ...(!item && !args.dryRun
          ? { state: 'failed', error: '还被引用' }
          : { state: 'ok', result: { blocked: !item } }),
      }))
      const report = path.join(s.p.root, 'report.json')
      if (op === 'asset.delete') {
        writeFileSync(report, JSON.stringify({ steps }))
        if (!args.dryRun && !ro(s.files[1])) del(s.files[1])
        return { ok: true, job: args.dryRun ? 'dry' : 'real' }
      }
      if (op === 'job.wait') return { ok: true, status: 'done', batch: { items: 2, failed: 1 }, report }
      return op === 'info' ? { ok: true, worlds: [], ops: ['job.start'], batchOps: ['asset.delete'] } : undefined
    })
    const paths = ['/Game/Used', '/Game/Free']
    const r = await runOp(userCtx(s.p), 'asset.delete', { paths, dryRunFirst: false })
    assert.equal(existsSync(s.files[1]), false)
    // 没删成的那个签出退回去
    assert.deepEqual(p4.opened(), { 'Free.uasset': 'delete' })
    await undo(userCtx(s.p), String(r.history))
    assert.equal(read(s.files[1]), '库里的 Free.uasset')
  },
)
