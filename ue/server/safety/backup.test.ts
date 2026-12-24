// 写盘前的备份和还原：真的在临时目录里写文件跑一遍；要还原的先核对有没有被后来的改动盖过。
// 用法（在仓库根）：node scripts/test.mjs ue server/safety/backup.test.ts
import assert from 'node:assert/strict'
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { after, beforeEach, test } from 'node:test'
import type { Card } from '../instances.ts'
import type { UeProject } from '../types.ts'
import { setCtx } from '../util.ts'
import { backupBefore, restoreBackup, sealBackup } from './backup.ts'
import { beforeClose, UnsavedError } from './bg-dirty.ts'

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
  cfg = { backupDays: 0 }
  await writeFile(file('A'), 'v1')
  assert.deepEqual(await backupBefore(p, 'save', [{ package: '/Game/A', file: file('A') }]), {})
  cfg = { backupMaxMB: 1 }
  await writeFile(file('Big'), Buffer.alloc(2 * 1024 * 1024))
  assert.deepEqual(await backupBefore(p, 'save', [{ package: '/Game/Big', file: file('Big') }]), {
    tooBig: ['/Game/Big'],
  })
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
