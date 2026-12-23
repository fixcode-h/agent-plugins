// 版本差异的进度：算到一半页面断线重连（换了连接 id），进度接到新连接上
import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import type { PluginServerContext } from '../../../sdk/server.ts'
import type { DiffProgress } from '../../shared/asset-diff/progress.ts'
import type { UeProject } from '../types.ts'
import { setCtx } from '../util.ts'
import { attachDiff, cancelDiff, DiffTracker } from './progress.ts'
import { assetDiffFor } from './snapshot.ts'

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

test('刚发起、还在看由谁读的时候换连接也认得出：之后的进度推给新连接', async () => {
  const project = { id: 'p', name: 'P', root: path.join(tmpdir(), 'ue-asset-diff-none') } as UeProject
  const work = assetDiffFor(project, '/Game/A', null, null, { req: 'r3', conn: 'old' })
  assert.deepEqual(attachDiff('r3', 'new'), { running: true })
  await assert.rejects(work, /两边都没有这个资源文件/)
  assert.equal(pushed.at(-1)?.to, 'new')
  // 出错也要登记完，不留着
  assert.deepEqual(attachDiff('r3', 'new'), { running: false })
})
