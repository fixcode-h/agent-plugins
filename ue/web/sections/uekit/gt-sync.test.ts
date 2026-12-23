// GameTest 页补取：推送断过又连上之后问什么、不问什么
import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'
import type { WebHost } from '../../../../sdk/web.ts'
import { setHost } from '../../host.ts'
import { syncPage, type GtSync } from './gt-sync.ts'
import type { GtJob } from './gt-run/types.ts'

const asked: string[] = []
let job: Partial<GtJob> = {}
setHost({
  t: (s: string) => s,
  api: {
    post: async (_: string, body: { op: string }) => {
      asked.push(body.op)
      return body.op === 'gt.job' ? job : { recording: false }
    },
  },
} as unknown as WebHost)

const settle = () => new Promise((r) => setTimeout(r, 5))
let reloads = 0
const view: { job?: GtJob } = {}
const shownRun = () => view.job?.runId
let linked: boolean | undefined
const page = (over: Partial<GtSync> = {}): GtSync => ({
  project: 'p',
  gtVersion: '2.23.0',
  installed: true,
  live: true,
  reload: () => void reloads++,
  setJob: (v) => void (view.job = typeof v === 'function' ? v(view.job) : v),
  setRec: () => {},
  setHandlerSource: () => {},
  setLinked: (on) => void (linked = on),
  ...over,
})
beforeEach(() => {
  asked.length = 0
  reloads = 0
  view.job = undefined
  linked = undefined
  job = { runId: 'r', busy: false, status: 'finished', steps: [] }
})

test('装了、编辑器开着：重拉列表，作业和录制都按现在的来', async () => {
  view.job = { runId: 'r', busy: true, status: 'running' } as GtJob
  syncPage(page(), true)
  await settle()
  assert.equal(reloads, 1)
  assert.equal(view.job?.busy, false)
  assert.equal(linked, true)
  assert.ok(asked.includes('gt.record.status'))
})

test('没装 GameTest 什么都不问；编辑器没开只重拉磁盘上的列表', async () => {
  syncPage(page({ installed: false }), true)
  assert.equal(reloads, 0)
  syncPage(page({ live: false }), false)
  await settle()
  assert.equal(reloads, 1)
  assert.deepEqual(asked, [])
  // 没连着不在这里改：服务端会推 link，补取时说「没连上」会盖掉刚推来的「连上了」
  assert.equal(linked, undefined)
})

test('本来没在看作业：断开期间早就跑完的不冒出来，正在跑的才显示', async () => {
  syncPage(page(), true)
  await settle()
  assert.equal(shownRun(), undefined)
  job = { runId: 'r2', busy: true, status: 'running', steps: [] }
  syncPage(page(), true)
  await settle()
  assert.equal(shownRun(), 'r2')
})
