// 关后台编辑器：卡死、问不到时要有出路，不能只剩一句报错（那样人只能去任务管理器结束进程）；关不成的报错写明去哪处理。
// 用法（在仓库根）：node scripts/test.mjs ue server/safety/bg-dirty.test.ts
import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { closeBackground } from '../editor.ts'
import { stopByUser } from '../editor-close/bg-stop.ts'
import { cleanupFakes, fakeProcess, fakeProject, fakeUe, userCtx, type Reply } from '../test-kit/fake-ue.ts'
import { alive } from '../util.ts'
import { beforeClose, NoReplyError, UnsavedError } from './bg-dirty.ts'
import { saveAndWait } from './save.ts'

after(cleanupFakes)

/** 后台编辑器里有 /Game/A 没保存 */
const dirty: Reply = (op) => (op === 'asset.dirty' ? { ok: true, items: [{ package: '/Game/A' }] } : { ok: true })
const background = async (reply: Reply, bridge = '2.29.0') => {
  const p = await fakeProject()
  const child = fakeProcess()
  const ue = await fakeUe(p, { kind: 'background', bridge, pid: child.pid, reply })
  return { p, child, ...ue }
}

test('没有回应：和「有没保存的」分得开，网页才知道要给「强制关闭」', async () => {
  const b = await background(() => undefined)
  await assert.rejects(
    () => beforeClose(b.p, b.card, true),
    (e: Error) => e instanceof NoReplyError && e.packages.length === 0 && !/概览/.test(e.message),
  )
  // 启动、编译前面板自己关：没有框可弹，报错里要写去哪强制关闭
  await assert.rejects(
    () => beforeClose(b.p, b.card, false),
    (e: Error) => e instanceof NoReplyError && /「后台」小块，可以强制关闭/.test(e.message),
  )
})

test('面板自己关不成：旧 UELink、另存失败都列出是哪些，写明去哪保存或丢掉', async () => {
  const old = await background(dirty, '2.28.0')
  const where = (e: Error) =>
    e instanceof UnsavedError && e.packages[0] === '/Game/A' && /「后台」小块，可以保存或丢掉/.test(e.message)
  await assert.rejects(() => beforeClose(old.p, old.card, false), where)
  assert.deepEqual(
    old.calls.map((c) => c.op),
    ['asset.dirty'],
  )
  // 磁盘满了没另存成：不能照样关掉
  const full = await background((op, a) =>
    op === 'asset.rescue' ? { ok: false, error: '有包没能另存：磁盘满' } : dirty(op, a),
  )
  await assert.rejects(
    () => beforeClose(full.p, full.card, false),
    (e: Error) => where(e) && /磁盘满/.test(e.message),
  )
})

test('自动又试一次：没保存的还是上次没存成的那几个，不再另存一份；换了别的、有人点的才再存', async () => {
  // 盯前台的那条半分钟试一次，每次都把别的包又写一份到新目录，磁盘快满时会把它填满
  let items = [{ package: '/Game/A' }]
  const b = await background((op) =>
    op === 'asset.dirty' ? { ok: true, items } : { ok: false, error: '有包没能另存：磁盘满' },
  )
  const rescues = () => b.calls.filter((c) => c.op === 'asset.rescue').length
  const close = (retry: boolean) =>
    assert.rejects(
      () => beforeClose(b.p, b.card, false, retry),
      (e: Error) => e instanceof UnsavedError && /磁盘满/.test(e.message),
    )
  await close(true)
  await close(true)
  assert.equal(rescues(), 1)
  await close(false)
  assert.equal(rescues(), 2)
  items = [{ package: '/Game/B' }]
  await close(true)
  assert.equal(rescues(), 3)
})

test('Agent 关不掉时说清楚怎么存：前台也开着，不写目标存的是前台的', async () => {
  const b = await background(dirty, '2.28.0')
  await assert.rejects(() => closeBackground(b.p, 'agent'), /ue_save.*"instance":"background".*discard=true/)
  assert.ok(alive(b.card.pid))
})

test('网页点关：有没保存的、没回应都不关进程，带回是哪种情况；选了强制才真关', async () => {
  const b = await background(dirty)
  assert.deepEqual(await stopByUser(b.p, false), { ok: false, unsaved: ['/Game/A'] })
  assert.ok(alive(b.card.pid))

  const hung = await background(() => undefined)
  const r = await stopByUser(hung.p, false)
  assert.ok(!r.ok && 'unknown' in r && /没有回应/.test(r.reason))
  assert.ok(alive(hung.card.pid))
  // Agent 看不到网页的框，要告诉它带哪个参数
  await assert.rejects(() => closeBackground(hung.p, 'agent'), /discard=true/)
  // 卡死的进程不再问它，直接结束
  const asked = hung.calls.length
  assert.deepEqual(await stopByUser(hung.p, true), { ok: true })
  assert.equal(hung.calls.length, asked)
  assert.ok(!alive(hung.card.pid))
})

test('框里的「保存并关闭」：前台编辑器也开着时，存的是后台那个进程里的', async () => {
  // 以前保存按默认目标发给前台编辑器，后台里的改动存不下来，只剩丢掉
  const saved: string[] = []
  const b = await background((op) => {
    if (op === 'asset.save') saved.push('background')
    if (op === 'asset.save') return { ok: true, saved: ['A.uasset'], savedPackages: ['/Game/A'] }
    return { ok: true, items: saved.length ? [] : [{ package: '/Game/A', file: 'A.uasset' }] }
  })
  await fakeUe(b.p, {
    kind: 'editor',
    reply: (op) => {
      if (op === 'asset.save') saved.push('editor')
      return { ok: true, items: [], saved: ['A.uasset'] }
    },
  })
  const ctx = { ...userCtx(b.p), target: { instance: 'background' } }
  assert.equal((await saveAndWait(ctx, ['/Game/A'], { compile: false })).state, 'saved')
  assert.deepEqual(saved, ['background'])
  assert.deepEqual(await stopByUser(b.p, false), { ok: true })
  assert.ok(!alive(b.card.pid))
})
