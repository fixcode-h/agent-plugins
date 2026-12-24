// 写盘前的备份和还原：真的在临时目录里写文件跑一遍；要还原的先核对有没有被后来的改动盖过。
// 用法（在仓库根）：node scripts/test.mjs ue server/safety/backup.test.ts
import assert from 'node:assert/strict'
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, stat, utimes, writeFile } from 'node:fs/promises'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { after, beforeEach, test } from 'node:test'
import type { Card } from '../instances.ts'
import type { UeProject } from '../types.ts'
import { setCtx } from '../util.ts'
import { backupBefore, holdBackup, readBackup, sealBackup, settleFailedBackup } from './backup.ts'
import { beforeClose, UnsavedError } from './bg-dirty.ts'
import { restoreBackup } from './restore.ts'

let cfg: Record<string, unknown> = {}
const data = await mkdtemp(path.join(os.tmpdir(), 'ue-backup-data-'))
setCtx({ config: () => cfg, dataDir: data, t: (s: string) => s, emit: () => undefined } as unknown as Parameters<
  typeof setCtx
>[0])

const roots: string[] = [data]
const servers: http.Server[] = []
after(async () => {
  for (const s of servers) s.close()
  for (const r of roots) await rm(r, { recursive: true, force: true })
})
beforeEach(() => void (cfg = {}))

async function project() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ue-backup-'))
  roots.push(root)
  await mkdir(path.join(root, 'Content'), { recursive: true })
  const p = { id: 'p1', root, name: 'Fake' } as unknown as UeProject
  return { p, file: (n: string) => path.join(root, 'Content', `${n}.uasset`) }
}

const backups = (p: UeProject) => path.join(p.root, 'Saved', 'UELink', 'Backup')

test('存错了能还原，还原错了还能换回来', async () => {
  const { p, file } = await project()
  await writeFile(file('A'), 'v1')
  await chmod(file('A'), 0o444)
  const b = await backupBefore(p, 'save', [{ package: '/Game/A', file: file('A') }])
  await chmod(file('A'), 0o644)
  await writeFile(file('A'), 'v2 改坏了')
  assert.ok(await sealBackup(b.dir!, () => true))
  const r = await restoreBackup(p, b.dir!)
  assert.equal(await readFile(file('A'), 'utf8'), 'v1')
  // 备份时是只读的（P4 没签出）：还原出来要能写
  assert.ok((await stat(file('A'))).mode & 0o200)
  await restoreBackup(p, r.redo as string)
  assert.equal(await readFile(file('A'), 'utf8'), 'v2 改坏了')
})

test('写完之后又被改过：不还原，免得盖掉后来的改动', async () => {
  const { p, file } = await project()
  await writeFile(file('A'), 'v1')
  const b = await backupBefore(p, 'save', [{ package: '/Game/A', file: file('A') }])
  await writeFile(file('A'), 'v2')
  await sealBackup(b.dir!, () => true)
  await writeFile(file('A'), '别人又改了一次')
  await assert.rejects(() => restoreBackup(p, b.dir!), /又变过/)
  assert.equal(await readFile(file('A'), 'utf8'), '别人又改了一次')
})

test('删掉的能放回来；同一次里新建的留着', async () => {
  const { p, file } = await project()
  await writeFile(file('A'), 'v1')
  const b = await backupBefore(p, 'delete', [
    { package: '/Game/A', file: file('A') },
    { package: '/Game/New', file: file('New') },
  ])
  await rm(file('A'))
  await writeFile(file('New'), 'n')
  await sealBackup(b.dir!, () => true)
  const r = await restoreBackup(p, b.dir!)
  assert.equal(await readFile(file('A'), 'utf8'), 'v1')
  assert.equal(await readFile(file('New'), 'utf8'), 'n')
  assert.match(String(r.note), /New|没有旧版本/)
})

test('没有旧版本、关掉了、太大：不留备份目录', async () => {
  const { p, file } = await project()
  const b = await backupBefore(p, 'save', [{ package: '/Game/N', file: file('N') }])
  await writeFile(file('N'), 'n')
  assert.equal(await sealBackup(b.dir!, () => true), false)
  assert.deepEqual(await readdir(path.join(p.root, 'Saved', 'UELink', 'Backup')), [])
  for (const [c, n] of [
    [{ backupDays: 0 }, 'A'],
    [{ backupMaxMB: 1 }, 'Big'],
  ] as const) {
    cfg = c
    await writeFile(file(n), Buffer.alloc(2 * 1024 * 1024))
    const x = await backupBefore(p, 'save', [{ package: `/Game/${n}`, file: file(n) }])
    assert.deepEqual(x.tooBig, n === 'Big' ? ['/Game/Big'] : undefined)
    await writeFile(file(n), 'v2')
    assert.equal(await sealBackup(x.dir!, () => true), false)
    assert.deepEqual(await readdir(backups(p)), [])
  }
})

test('连着撤回两次保存：还原出来的文件时间是新的，也认得出它就是当时存的那份，不说「又变过」', async () => {
  const { p, file } = await project()
  const dirs: string[] = []
  await writeFile(file('A'), 'v1')
  for (const v of ['v2', 'v3']) {
    const b = await backupBefore(p, 'save', [{ package: '/Game/A', file: file('A') }])
    await writeFile(file('A'), v)
    await sealBackup(b.dir!, () => true)
    dirs.push(b.dir!)
  }
  await restoreBackup(p, dirs[1])
  assert.equal(await readFile(file('A'), 'utf8'), 'v2')
  // Linux / Mac 上拷出来的是拷的那一刻的时间
  await utimes(file('A'), new Date(), new Date(Date.now() + 5000))
  await restoreBackup(p, dirs[0])
  assert.equal(await readFile(file('A'), 'utf8'), 'v1')
})

test('正拿来还原的那份不会被清旧备份删掉：以前拷到一半目录没了，磁盘停在一半新一半旧', async () => {
  const { p, file } = await project()
  const files = Array.from({ length: 12 }, (_, i) => ({ package: `/Game/M${i}`, file: file(`M${i}`) }))
  for (const f of files) await writeFile(f.file, Buffer.alloc(3 * 1024 * 1024, 1))
  const b = await backupBefore(p, 'save', files)
  for (const f of files) await writeFile(f.file, Buffer.alloc(3 * 1024 * 1024, 2))
  await sealBackup(b.dir!, () => true)
  // 已经过了保留天数，还原前留的底又让总大小超过上限：两条都轮到它被清
  await utimes(b.dir!, new Date(), new Date(Date.now() - 8 * 86400000))
  cfg = { backupMaxMB: 60 }
  await restoreBackup(p, b.dir!)
  for (const f of files) assert.equal((await readFile(f.file))[0], 1)
})

test('用着的备份用完了照样会被清：不能越攒越多', async () => {
  const { p, file } = await project()
  await writeFile(file('A'), 'v1')
  const old = (await backupBefore(p, 'save', [{ package: '/Game/A', file: file('A') }])).dir!
  await writeFile(file('A'), 'v2')
  await sealBackup(old, () => true)
  await utimes(old, new Date(), new Date(Date.now() - 8 * 86400000))
  const again = async () => {
    const b = await backupBefore(p, 'save', [{ package: '/Game/A', file: file('A') }])
    // 清理在后台做：等它这一轮跑完
    await new Promise((r) => setTimeout(r, 100))
    await sealBackup(b.dir!, () => false)
  }
  await holdBackup(old, again)
  assert.ok(await readBackup(old))
  await again()
  assert.equal(await readBackup(old), null)
})

test('UE 明确说保存失败：其实写了的那几个留着备份、能还原；一个没写就不留', async () => {
  const { p, file } = await project()
  const files = ['A', 'B'].map((n) => ({ package: `/Game/${n}`, file: file(n) }))
  for (const f of files) await writeFile(f.file, 'v1')
  const none = await backupBefore(p, 'save', files)
  assert.equal(await settleFailedBackup(none.dir!, true), null)
  assert.equal(await readBackup(none.dir!), null)
  const some = await backupBefore(p, 'save', files)
  await writeFile(file('A'), 'v2')
  assert.deepEqual(await settleFailedBackup(some.dir!, true), { touched: [file('A')], unsure: false })
  assert.deepEqual(
    (await readBackup(some.dir!))?.files.map((f) => f.package),
    ['/Game/A'],
  )
  await restoreBackup(p, some.dir!)
  assert.equal(await readFile(file('A'), 'utf8'), 'v1')
})

test('关掉了备份也认得出 UE 说失败时其实写了哪几个：不然 P4 里漏登记、占用一直不放', async () => {
  const { p, file } = await project()
  cfg = { backupDays: 0 }
  await writeFile(file('A'), 'v1')
  const b = await backupBefore(p, 'save', [{ package: '/Game/A', file: file('A') }])
  await writeFile(file('A'), 'v2 坏的')
  assert.deepEqual(await settleFailedBackup(b.dir!, true), { touched: [file('A')], unsure: false })
})

test('没等到回复的保存：备份整份留着；后来写进去了能还原，一直没写就说不用还原', async () => {
  const { p, file } = await project()
  const files = ['A', 'B'].map((n) => ({ package: `/Game/${n}`, file: file(n) }))
  for (const f of files) await writeFile(f.file, 'v1')
  const b = await backupBefore(p, 'save', files)
  assert.deepEqual(await settleFailedBackup(b.dir!, false), { touched: [], unsure: true })
  await assert.rejects(() => restoreBackup(p, b.dir!), /不用还原/)
  // UE 缓过来，过了一会儿才写进去
  await writeFile(file('B'), 'v2 坏的')
  const r = await restoreBackup(p, b.dir!)
  assert.deepEqual(r.restored, ['/Game/B'])
  assert.equal(await readFile(file('B'), 'utf8'), 'v1')
})

test('记录里的目录不在这个项目的备份目录下：不碰', async () => {
  const { p } = await project()
  await assert.rejects(() => restoreBackup(p, path.join(p.root, 'Content')), /没有还原/)
  await assert.rejects(
    () => restoreBackup(p, path.join(p.root, 'Saved', 'UELink', 'Backup', '..', '..', 'x')),
    /没有还原/,
  )
})

/** 假的后台编辑器：asset.dirty 回 dirty 里的包 */
async function background(dirty: string[] | null, bridge = '2.29.0') {
  const calls: string[] = []
  const server = http.createServer((req, res) => {
    let body = ''
    req.on('data', (c) => (body += c))
    req.on('end', () => {
      const { op } = JSON.parse(body) as { op: string }
      calls.push(op)
      if (!dirty) return res.end(JSON.stringify({ ok: false, error: '正忙' }))
      if (op === 'asset.dirty') return res.end(JSON.stringify({ ok: true, items: dirty.map((x) => ({ package: x })) }))
      res.end(JSON.stringify({ ok: true, dir: '/x/Rescue/1', files: dirty }))
    })
  })
  servers.push(server)
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const port = (server.address() as AddressInfo).port
  return { calls, card: { pid: port, port, token: 't', kind: 'background', bridge, project: '' } as unknown as Card }
}

test('关后台编辑器：没有没保存的直接关，有就拦下来并列出是哪些', async () => {
  const { p } = await project()
  assert.equal(await beforeClose(p, (await background([])).card, true), undefined)
  const b = await background(['/Game/A'])
  await assert.rejects(
    () => beforeClose(p, b.card, true),
    (e: UnsavedError) => e instanceof UnsavedError && e.packages[0] === '/Game/A' && /\/Game\/A/.test(e.message),
  )
  // 问不到时不能当成没有
  await assert.rejects(async () => beforeClose(p, (await background(null)).card, true), /先没有关它/)
})

test('面板自己要关：先另存一份再关；旧 UELink 不会另存，就不关', async () => {
  const { p } = await project()
  const b = await background(['/Game/A'])
  assert.match((await beforeClose(p, b.card, false)) ?? '', /另存到了/)
  assert.deepEqual(b.calls, ['asset.dirty', 'asset.rescue'])
  await assert.rejects(async () => beforeClose(p, (await background(['/Game/A'], '2.28.0')).card, false), UnsavedError)
})
