import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { ClientRegistry, ownerOf } from './clients.ts'
import { BridgeError, BridgeHost } from './host.ts'
import { ImageJobBox } from './jobs.ts'
import { WsConn } from './ws.ts'

const tmp = () => mkdtempSync(path.join(os.tmpdir(), 'gpt-image-mc-'))

test('接入方：发凭据、认人、撤销；另一个进程改了文件这边马上看到', () => {
  const dir = tmp()
  const a = new ClientRegistry(dir)
  const b = new ClientRegistry(dir) // 当成独立主机那一边
  const rec = a.issue('Codex · 本机', ['codex'])
  assert.match(rec.key, /^gc_[a-z0-9]{16}$/)
  assert.equal(b.resolve(rec.key)?.name, 'Codex · 本机')
  assert.equal(ownerOf(rec.key), `ext:${rec.key}`)
  a.revoke(rec.key)
  assert.equal(b.resolve(rec.key), undefined)
  assert.equal(b.resolve('not-a-key'), undefined)
})

test('任务箱：等不到先交回，做完后 wait 拿到结果；只认自己的任务；取消', async () => {
  const box = new ImageJobBox(tmp())
  let finish!: (v: Record<string, unknown>) => void
  const job = box.start(
    { owner: 'ext:a', client: 'A', tool: 'generate', title: '苹果', args: {}, cwd: '', outDir: '' },
    () => new Promise((r) => (finish = r)),
  )
  assert.equal((await box.wait('ext:a', job.id, 20))?.state, 'running')
  assert.equal(box.get('ext:b', job.id), undefined)
  setTimeout(() => finish({ ok: true, files: [] }), 10)
  const done = await box.wait('ext:a', job.id, 2000)
  assert.equal(done?.state, 'done')
  assert.deepEqual(done?.result, { ok: true, files: [] })

  const j2 = box.start(
    { owner: 'ext:a', client: 'A', tool: 'edit', title: '改', args: {}, cwd: '', outDir: '' },
    (ctl) => new Promise((_, reject) => ctl.signal.addEventListener('abort', () => reject(new Error('任务已取消')))),
  )
  assert.equal(box.cancel('ext:b', j2.id), false)
  assert.equal(box.cancel('ext:a', j2.id), true)
  assert.equal((await box.wait('ext:a', j2.id, 2000))?.state, 'cancelled')
})

test('任务箱：主机重启后，单张任务按原任务号续接，批量的报中断', async () => {
  const dir = tmp()
  const old = new ImageJobBox(dir)
  const meta = { owner: 'ext:a', client: 'A', title: 's', args: { prompt: 'x' }, cwd: '/w', outDir: '/o' }
  const one = old.start({ ...meta, tool: 'generate' }, (ctl) => (ctl.hostJob('host-1'), new Promise(() => {})))
  const many = old.start({ ...meta, tool: 'batch' }, () => new Promise(() => {}))
  // 登记以后下一拍才开跑，等它把扩展那边的任务号记下来
  await old.wait('ext:a', one.id, 10)
  old.saveNow()

  const fresh = new ImageJobBox(dir)
  fresh.load()
  const adopted: string[] = []
  const n = fresh.restore((j) => {
    if (j.tool === 'batch') return '这批中断了'
    return async () => (adopted.push(j.hostJobs.at(-1)!), { ok: true, again: j.id })
  })
  assert.equal(n, 1)
  assert.equal((await fresh.wait('ext:a', one.id, 1000))?.state, 'done')
  assert.deepEqual(adopted, ['host-1'])
  assert.equal(fresh.get('ext:a', many.id)?.state, 'failed')
  assert.match(String(fresh.get('ext:a', many.id)?.result?.error), /中断/)
})

test('任务箱：旧版独立主机交接时写的 jobs.json 也接得上；失败的留着错误码', async () => {
  const dir = tmp()
  // 1.5 的写法：标题叫 summary、进度叫 message
  const old = { owner: 'ext:a', client: 'A', args: { prompt: 'x' }, cwd: '/w', outDir: '/o', startedAt: Date.now() }
  writeFileSync(
    path.join(dir, 'jobs.json'),
    JSON.stringify([
      {
        ...old,
        id: 'j_1',
        tool: 'generate',
        summary: '苹果',
        state: 'running',
        message: '生成中',
        hostJobs: ['host-1'],
      },
      { ...old, id: 'j_2', tool: 'edit', summary: '去背景', state: 'done', result: { ok: true }, hostJobs: [] },
    ]),
  )
  const box = new ImageJobBox(dir)
  box.load()
  assert.equal(box.get('ext:a', 'j_1')?.title, '苹果')
  assert.deepEqual(box.get('ext:a', 'j_2')?.result, { ok: true })
  assert.equal(
    box.restore((j) => async () => {
      assert.deepEqual(j.hostJobs, ['host-1'])
      throw new BridgeError('额度受限', 'quota')
    }),
    1,
  )
  const done = await box.wait('ext:a', 'j_1', 1000)
  assert.equal(done?.state, 'failed')
  assert.deepEqual(done?.result, { ok: false, error: '额度受限', code: 'quota' })
})

/** 起一个主机，用假扩展连上去（照扩展的握手：chrome-extension 的 Origin + 配对令牌） */
async function hostWithExt(resume: string[], onJob?: (m: any, send: (x: unknown) => void) => void) {
  const port = 17000 + Math.floor(Math.random() * 2000)
  const host = new BridgeHost({
    port,
    token: 't',
    maxParallel: () => 2,
    workerIdleMin: () => 0,
    bundledVersion: () => '1',
    onChange: () => {},
    log: () => {},
  })
  await host.listen()
  const sock = await new Promise<import('node:net').Socket>((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1',
      port,
      path: '/?token=t',
      headers: {
        Connection: 'Upgrade',
        Upgrade: 'websocket',
        Origin: 'chrome-extension://x',
        'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==',
        'Sec-WebSocket-Version': '13',
      },
    })
    req.on('upgrade', (_res, s) => resolve(s))
    req.on('error', reject)
    req.end()
  })
  // 客户端发的帧要加掩码：这里只发短文本，直接拼
  const send = (obj: unknown) => {
    const p = Buffer.from(JSON.stringify(obj))
    const mask = Buffer.from([1, 2, 3, 4])
    const head =
      p.length < 126
        ? Buffer.from([0x81, 0x80 | p.length])
        : Buffer.from([0x81, 0x80 | 126, p.length >> 8, p.length & 255])
    const body = Buffer.from(p.map((b, i) => b ^ mask[i & 3]))
    sock.write(Buffer.concat([head, mask, body]))
  }
  const ext = new WsConn(sock)
  ext.on('message', (m: string) => onJob?.(JSON.parse(m), send))
  send({ type: 'hello', version: '1', resume })
  return { host, send, close: () => (sock.destroy(), host.close()) }
}

test('续接：主机重启前交出去的任务，扩展还在跑就接着等，不重发；早出的结果先存着', async () => {
  let resent = 0
  const t = await hostWithExt(['old-1', 'old-2'], (m) => m.type === 'job' && m.op === 'generate' && resent++)
  try {
    // old-2 在续接的人来之前就出了结果
    t.send({ type: 'result', id: 'old-2', ok: true, data: { images: [{ base64: 'x', mime: 'image/png' }] } })
    await new Promise((r) => setTimeout(r, 100))
    const early = await t.host.generate({}, { timeoutMs: 5000, taskId: 'ext:a', summary: 's', adoptId: 'old-2' })
    assert.equal(early.images.length, 1)
    const p = t.host.generate({}, { timeoutMs: 5000, taskId: 'ext:a', summary: 's', adoptId: 'old-1' })
    setTimeout(() => t.send({ type: 'result', id: 'old-1', ok: true, data: { images: [] } }), 100)
    assert.deepEqual((await p).images, [])
    // 扩展手上没有的：报中断，不重发
    await assert.rejects(
      t.host.generate({}, { timeoutMs: 5000, taskId: 'ext:a', summary: 's', adoptId: 'gone' }),
      /中断/,
    )
    assert.equal(resent, 0)
  } finally {
    t.close()
  }
})

test('任务带上接入方名字交给扩展；名额先到先得、做完就放', async () => {
  const seen: { id: string; client?: string }[] = []
  const t = await hostWithExt([], (m, send) => {
    if (m.type !== 'job' || m.op !== 'generate') return
    seen.push({ id: m.id, client: m.payload.client })
    setTimeout(() => send({ type: 'result', id: m.id, ok: true, data: { images: [] } }), 50)
  })
  try {
    const run = (client: string) =>
      t.host.generate({ newChat: true }, { timeoutMs: 5000, taskId: `ext:${client}`, summary: 's', clientName: client })
    await Promise.all([run('A'), run('A'), run('B')])
    assert.deepEqual(
      seen.map((x) => x.client),
      ['A', 'A', 'B'],
    )
    assert.equal(t.host.running, 0)
    await t.host.idle()
  } finally {
    t.close()
  }
})
