// 比图基线的面板侧操作（gt-baselines.ts）：读日志、接受为新基线、拒绝 baselines 之外的路径。
// 用法：node --test ue/server/uekit/gt-baselines.test.ts
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { before, test } from 'node:test'
import type { PluginServerContext } from '../../../sdk/server.ts'
import { setCtx } from '../util.ts'
import { baselineAction } from './gt-baselines.ts'

let root = ''
const BASE = 'Saved/GameTest/baselines/regression/bag/bag-main@1920x1080@zh.png'

before(async () => {
  setCtx({ t: (s: string) => s } as unknown as PluginServerContext)
  root = await mkdtemp(path.join(tmpdir(), 'gt-baselines-'))
  await mkdir(path.join(root, path.dirname(BASE)), { recursive: true })
  await writeFile(path.join(root, BASE), 'old')
  await writeFile(path.join(root, BASE.replace('1920x1080@zh', '1280x720@en')), 'other')
  const log = [
    { at: '2026-11-28T02:03:00Z', ok: true, created: true },
    { at: '2026-11-29T02:41:00Z', ok: true, ratio: 0.006 },
    'broken line',
    { at: '2026-11-30T10:12:00Z', ok: false, ratio: 0.034, current: 'Saved/GameTest/Runs/r1/03-bag-main-current.png' },
  ]
  await writeFile(
    path.join(root, BASE.replace(/\.png$/, '.log.jsonl')),
    log.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join('\n') + '\n',
  )
  await mkdir(path.join(root, 'Saved/GameTest/Runs/r1'), { recursive: true })
  await writeFile(path.join(root, 'Saved/GameTest/Runs/r1/03-bag-main-current.png'), 'new')
})

test('log：最新的在前，坏行跳过，列出其它分辨率', async () => {
  const r = (await baselineAction(root, { action: 'log', baseline: BASE })) as Awaited<
    ReturnType<typeof baselineAction>
  > & {
    log: { at: string }[]
    variants: { size: string; lang: string }[]
  }
  assert.equal(r.exists, true)
  assert.deepEqual(
    r.log.map((x) => x.at),
    ['2026-11-30T10:12:00Z', '2026-11-29T02:41:00Z', '2026-11-28T02:03:00Z'],
  )
  assert.deepEqual(r.variants.map((v) => `${v.size}@${v.lang}`).sort(), ['1280x720@en', '1920x1080@zh'])
})

test('accept：复制这次的图成基线，并记一条 accepted', async () => {
  await baselineAction(root, {
    action: 'accept',
    baseline: BASE,
    from: 'Saved/GameTest/Runs/r1/03-bag-main-current.png',
  })
  assert.equal(await readFile(path.join(root, BASE), 'utf8'), 'new')
  const r = (await baselineAction(root, { action: 'log', baseline: BASE })) as { log: { accepted?: boolean }[] }
  assert.equal(r.log[0].accepted, true)
})

test('baselines 目录外、不是 png 的一律拒绝', async () => {
  await assert.rejects(baselineAction(root, { action: 'accept', baseline: 'Content/Foo.png', from: 'x.png' }))
  await assert.rejects(baselineAction(root, { action: 'log', baseline: 'Saved/GameTest/baselines/a.txt' }))
  await assert.rejects(baselineAction(root, { action: 'log', baseline: '../../etc/baselines/x.png' }))
})
