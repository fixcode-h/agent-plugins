// 编辑器启动进度：推送断开期间起好或失败了，重连后补问结局，只报一次
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { LaunchProgress } from '../../server/types.ts'
import { catchUpLaunch, seedLaunch, takeLaunch } from './store.ts'

const run = (startedAt: number, more: Partial<LaunchProgress> = {}): LaunchProgress => ({
  pid: 1,
  startedAt,
  expectedMs: 1000,
  stage: 'init',
  percent: 10,
  status: 'running',
  ...more,
})

test('断开期间启动失败：重连后报一次，晚到的推送不再报第二次', async () => {
  seedLaunch('p1', run(100))
  const failed = run(100, { status: 'failed', error: '退出码 3' })
  const got = await catchUpLaunch('p1', async (at) => (at === 100 ? { launch: failed } : {}))
  assert.equal(got?.error, '退出码 3')
  assert.equal(takeLaunch('p1', failed), undefined)
  let asked = 0
  await catchUpLaunch('p1', async () => (asked++, {}))
  assert.equal(asked, 0, '没在跟启动就不问')
})

test('还在启动就接着跟，面板重启过没人跟了就收起进度', async () => {
  seedLaunch('p2', run(200))
  assert.equal(await catchUpLaunch('p2', async () => ({ launch: run(200, { percent: 60 }) })), undefined)
  assert.equal(await catchUpLaunch('p2', async () => ({})), undefined)
  let asked = 0
  await catchUpLaunch('p2', async () => (asked++, {}))
  assert.equal(asked, 0)
})

test('问的途中又点了一次启动：旧那次的结局不算数', async () => {
  seedLaunch('p3', run(300))
  const got = await catchUpLaunch('p3', async () => {
    seedLaunch('p3', run(400))
    return { launch: run(300, { status: 'failed' }) }
  })
  assert.equal(got, undefined)
  assert.equal(takeLaunch('p3', run(400, { status: 'ready' }))?.status, 'ready')
})
