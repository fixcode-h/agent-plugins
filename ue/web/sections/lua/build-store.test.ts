// Lua 编译的网页状态：推送断过又连上时重取，编译早结束了的不再停在「编译中」
import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'
import type { WebHost } from '../../../../sdk/web.ts'
import { setHost } from '../../host.ts'
import { buildEntry, loadBuild, watchBuild } from './build-store.ts'

let status = 'running'
let fail = ''
let conn = ''
const asked: string[] = []
const conns = new Set<(c: string) => void>()
const pushes = new Set<(d: unknown) => void>()

setHost({
  t: (s: string) => s,
  api: {
    get: async (url: string) => {
      asked.push(url)
      if (fail) throw new Error(fail)
      const lines = status === 'running' ? ['a'] : ['a', 'b']
      return { changes: { files: [] }, current: { id: 'r1', status, errors: [], lines, droppedLines: 0 } }
    },
  },
  events: {
    conn: () => conn,
    on: (_: string, f: (d: unknown) => void) => {
      pushes.add(f)
      return () => void pushes.delete(f)
    },
    onConnect: (f: (c: string) => void) => {
      conns.add(f)
      if (conn) f(conn)
      return () => void conns.delete(f)
    },
  },
} as unknown as WebHost)

const connect = (id: string) => {
  conn = id
  for (const f of conns) f(id)
}
const settle = () => new Promise((r) => setTimeout(r, 5))
const statusOf = (id: string) => buildEntry(id).snap?.current?.status
beforeEach(() => {
  asked.length = 0
  fail = ''
  status = 'running'
})

test('断开期间编完了：连上后重取，不再显示「编译中」；第一次连上不多取', async () => {
  const off = watchBuild('p1')
  await settle()
  connect('c1')
  await settle()
  assert.equal(asked.length, 1, '打开时取一次，第一次连上不再取')
  assert.equal(statusOf('p1'), 'running')
  // 断线期间编完，结束那条推送没人收到
  conn = ''
  status = 'ok'
  connect('c2')
  await settle()
  assert.equal(statusOf('p1'), 'ok')
  assert.deepEqual(buildEntry('p1').snap?.current?.lines, ['a', 'b'])
  off()
})

test('重连后没取到：留着原来的内容，下次连上再取', async () => {
  const off = watchBuild('p2')
  await settle()
  fail = '连不上'
  connect('c3')
  await settle()
  assert.equal(statusOf('p2'), 'running')
  assert.equal(buildEntry('p2').error, '连不上')
  fail = ''
  status = 'failed'
  connect('c4')
  await settle()
  assert.equal(statusOf('p2'), 'failed')
  assert.equal(buildEntry('p2').error, undefined)
  off()
})

test('没在看的项目重连时不取，下次打开再取', async () => {
  watchBuild('p3')()
  await settle()
  asked.length = 0
  status = 'ok'
  connect('c5')
  await settle()
  assert.deepEqual(asked, [])
  const off = watchBuild('p3')
  await settle()
  assert.equal(asked.length, 1)
  assert.equal(statusOf('p3'), 'ok')
  off()
  // 没断过的再打开就不取了
  watchBuild('p3')()
  await settle()
  assert.equal(asked.length, 1)
  await loadBuild('p3')
})
