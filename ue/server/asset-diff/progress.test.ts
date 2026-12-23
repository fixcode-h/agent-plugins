// 版本差异的进度：算到一半页面断线重连（换了连接 id），进度接到新连接上
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { PluginServerContext } from '../../../sdk/server.ts'
import type { DiffProgress } from '../../shared/asset-diff/progress.ts'
import { setCtx } from '../util.ts'
import { attachDiff, cancelDiff, DiffTracker } from './progress.ts'

const pushed: { to: string; state: string }[] = []
setCtx({
  t: (s: string) => s,
  pages: { push: (_: string, d: DiffProgress, to: string) => pushed.push({ to, state: d.steps[0].state }) },
} as unknown as PluginServerContext)

test('换连接后马上推一次现在的进度，之后都推给新连接；算完了告诉页面不用等', async () => {
  const run = new DiffTracker('r1', 'old', [{ id: 'fetch-a', label: '取旧版本' }])
  let finish = () => {}
  const work = run.step('fetch-a', () => new Promise<void>((r) => (finish = r)))
  assert.deepEqual(attachDiff('r1', 'new'), { running: true })
  assert.deepEqual(pushed.at(-1), { to: 'new', state: 'run' })
  finish()
  await work
  assert.deepEqual(pushed.at(-1), { to: 'new', state: 'ok' })
  assert.ok(pushed.filter((x) => x.to === 'old').length > 0)
  run.end()
  assert.deepEqual(attachDiff('r1', 'new'), { running: false })
})

test('取消照旧：正在等的那一步马上结束', async () => {
  const run = new DiffTracker('r2', 'c', [{ id: 'fetch-a', label: '取旧版本' }])
  const work = run.step('fetch-a', () => new Promise<void>(() => {}))
  assert.deepEqual(cancelDiff('r2'), { cancelled: true })
  await assert.rejects(work, /已取消/)
  run.end()
  assert.deepEqual(cancelDiff('r2'), { cancelled: false })
})
