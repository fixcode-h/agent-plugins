// 启动的结局留一份：中途断线的页面回来时按 startedAt 问得到
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import type { PluginServerContext } from '../../../sdk/server.ts'
import type { LaunchProgress, UeProject } from '../types.ts'
import { setCtx } from '../util.ts'
import { launchOutcome, stopAllLaunchTracks, trackLaunch } from './track.ts'

test('在跟的给进度，失败了给结局，别的启动不混进来', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'ue-track-'))
  let ended = (_: LaunchProgress) => {}
  const done = new Promise<LaunchProgress>((r) => (ended = r))
  setCtx({
    dataDir: path.join(root, 'data'),
    t: (s: string) => s,
    pages: { push: (_: string, d: LaunchProgress) => d.status !== 'running' && ended(d) },
  } as unknown as PluginServerContext)
  const p = { id: 'p1', name: 'P', root, uname: 'P' } as UeProject
  const { startedAt } = await trackLaunch(p, { pid: 1, poll: async () => ({ failed: '编译没过' }) })
  assert.equal(launchOutcome('p1', startedAt).launch?.status, 'running')
  await done
  assert.equal(launchOutcome('p1', startedAt).launch?.error, '编译没过')
  assert.deepEqual(launchOutcome('p1', startedAt - 1), {})
  stopAllLaunchTracks()
  assert.deepEqual(launchOutcome('p1', startedAt), {})
  await rm(root, { recursive: true, force: true })
})
