// 读作业：结果太长时 UE 只回摘要，其余从文件读
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { WebHost } from '../../../../../sdk/web.ts'
import { setHost } from '../../../host.ts'
import { loadJob } from './types.ts'

const head = {
  runId: 'r',
  status: 'running',
  busy: true,
  total: 30,
  failed: 0,
  game: { running: true },
  // UE 的摘要里 batch 只有数目，没有每个场景的明细
  batch: { id: 'b', active: true, total: 2, passed: 1, failed: 0 },
  truncated: true,
  file: 'job.json',
}
const items = [{ scenario: 'a.json', name: 'a', status: 'passed' }]
let report: () => unknown = () => undefined

setHost({
  t: (s: string) => s,
  api: {
    post: async (url: string) => (url.endsWith('/op') ? head : report()),
  },
} as unknown as WebHost)

test('批量明细用文件里那份：摘要里没有，用摘要的会让跑过的场景整个不见', async () => {
  report = () => ({ steps: [{ index: 0, action: 'wait', status: 'succeeded' }], batch: { ...head.batch, items } })
  const job = await loadJob('p', 1)
  assert.deepEqual(job.batch?.items, items)
  assert.equal(job.steps.length, 1)
  assert.deepEqual(job.game, { running: true })
})

test('文件读不到时照摘要显示，步骤当空的', async () => {
  report = () => {
    throw new Error('没有这个文件')
  }
  const job = await loadJob('p', 1)
  assert.equal(job.batch?.id, 'b')
  assert.deepEqual(job.steps, [])
})
