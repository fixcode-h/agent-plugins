// 批量（batch/）：UELink 2.14 的批量作业怎么调、汇总怎么整理、整批撤回怎么拼。
// 用法（在仓库根）：node scripts/test.mjs ue server/batch/batch.test.ts
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import type { Card } from '../instances.ts'
import { runAsJob } from '../long-ops.ts'
import { retryItems } from './retry.ts'
import { cleanupFakes, fakeProject, fakeUe, userCtx } from '../test-kit/fake-ue.ts'
import { changes, formatBatch, runBatch, stoppedNote } from './run.ts'
import { batchUndo, itemPaths, type ReportStep } from './undo.ts'

/** 假桥接：batchOps 里登记的操作收到 paths 时回作业号，job.wait 回批量汇总 */
function fakeBridge(batchOps: string[]) {
  const calls: { op: string; args: Record<string, unknown> }[] = []
  const server = http.createServer((req, res) => {
    let body = ''
    req.on('data', (c) => (body += c))
    req.on('end', () => {
      const send = (o: unknown) => res.end(JSON.stringify(o))
      if (req.url === '/info') return send({ ok: true, ops: ['bp.edit', 'job.start', 'job.wait'], batchOps })
      const { op, args } = JSON.parse(body) as { op: string; args: Record<string, unknown> }
      calls.push({ op, args })
      if (op === 'bp.edit') return send({ ok: true, job: 'uelink-7', batch: true, items: 2, status: 'queued' })
      if (op === 'job.wait')
        return send({
          ok: true,
          id: args.id,
          status: 'failed',
          total: 4,
          batch: {
            op: 'bp.edit',
            items: 2,
            ok: 1,
            failed: 1,
            list: [{ path: '/Game/B', state: 'failed', error: 'x' }],
          },
        })
      send({ ok: false, error: `不支持 ${op}` })
    })
  })
  return new Promise<{ card: Card; calls: typeof calls; close: () => void }>((resolve) =>
    server.listen(0, '127.0.0.1', () => {
      const port = (server.address() as AddressInfo).port
      const card = {
        pid: port,
        port,
        token: 't',
        kind: 'editor',
        engine: '5.4',
        bridge: '2.14.0',
        project: '',
        startedAt: '',
      }
      resolve({ card, calls, close: () => server.close() })
    }),
  )
}

const opened: (() => void)[] = []
after(() => opened.forEach((c) => c()))

test('批量：操作本身带 paths 调，拿到作业号后等汇总，失败的资源不按报错抛', async () => {
  const b = await fakeBridge(['bp.edit'])
  opened.push(b.close)
  const r = await runAsJob(b.card, 'bp.edit', { paths: ['/Game/A', '/Game/B'], ops: [] }, 5000)
  assert.equal(r.done, true)
  assert.equal((r.res.batch as { failed: number }).failed, 1)
  assert.deepEqual(
    b.calls.map((c) => c.op),
    ['bp.edit', 'job.wait'],
  )
  assert.deepEqual(b.calls[0].args.paths, ['/Game/A', '/Game/B'])
})

test('批量：UELink 不支持时报错说明要升级', async () => {
  const b = await fakeBridge([])
  opened.push(b.close)
  await assert.rejects(runAsJob(b.card, 'bp.edit', { paths: ['/Game/A'] }, 5000), /UELink 2\.14/)
})

async function report(steps: ReportStep[]) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ue-batch-'))
  const file = path.join(dir, 'uelink-7.json')
  await writeFile(file, JSON.stringify({ steps }), 'utf8')
  return file
}

test('整批撤回：改成功且没被回滚的按倒序交给 asset.undo', async () => {
  const file = await report([
    { op: 'bp.edit', state: 'ok', item: 0, phase: 'apply', args: { path: '/Game/A' }, result: { tx: 'a' } },
    { op: 'bp.edit', state: 'ok', item: 1, phase: 'apply', args: { path: '/Game/B' }, result: { tx: 'b' } },
    { op: 'bp.edit', state: 'ok', item: 2, phase: 'apply', args: { path: '/Game/C' }, result: { tx: 'c' } },
    { op: 'asset.undo', state: 'ok', item: 1, phase: 'undo', args: { path: '/Game/B' } },
  ])
  const u = (await batchUndo('bp.edit', { report: file })) as { undo: { op: string; args: { items: unknown[] } } }
  assert.equal(u.undo.op, 'asset.undo')
  assert.deepEqual(u.undo.args.items, [
    { path: '/Game/C', tx: 'c' },
    { path: '/Game/A', tx: 'a' },
  ])
})

test('整批撤回：set 用 prev 设回去', async () => {
  const file = await report([
    { op: 'set', state: 'ok', item: 0, phase: 'apply', args: { path: '/Game/A', prop: 'Hp' }, result: { prev: 10 } },
  ])
  const u = (await batchUndo('set', { report: file })) as { undo: { op: string; args: { items: unknown[] } } }
  assert.deepEqual(u.undo.args.items, [{ path: '/Game/A', prop: 'Hp', value: 10 }])
})

test('汇总：每个资源一行，读的结果不大时直接附上', async () => {
  const file = await report([
    {
      op: 'bp.outline',
      state: 'ok',
      item: 0,
      phase: 'run',
      args: { path: '/Game/A' },
      result: { parent: 'Actor', variables: [1, 2] },
    },
  ])
  const o = await formatBatch(
    {
      id: 'uelink-7',
      status: 'done',
      report: file,
      batch: { items: 1, ok: 1, list: [{ path: '/Game/A', state: 'ok' }] },
    },
    false,
  )
  assert.equal(o.ok, 1)
  assert.match((o.lines as string[])[0], /\/Game\/A {2}ok {2}.*variables=2/)
  assert.deepEqual(Object.keys(o.results as object), ['/Game/A'])
})

test('参数里的资源路径：paths 或 items', () => {
  assert.deepEqual(itemPaths({ paths: ['/Game/A'] }), ['/Game/A'])
  assert.deepEqual(itemPaths({ items: [{ path: '/Game/B', to: '/Game/C' }] }), ['/Game/B'])
})

test('改前改后：从结果里取 prev → value，跳过的写当前值', () => {
  assert.deepEqual(changes({ results: [{ prop: 'Speed', prev: 1, value: 2 }] }), ['Speed: 1 → 2'])
  assert.deepEqual(changes({ rows: [{ row: 'R1', prev: 'a', skipped: true }] }), ['R1: 跳过（当前 a）'])
  assert.deepEqual(changes({ ok: true }), [])
})

test('重做失败的：只取没成功的资源，用真改那步的参数', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ue-retry-'))
  const dir = path.join(root, 'Saved', 'UELink', 'jobs')
  await mkdir(dir, { recursive: true })
  await writeFile(
    path.join(dir, 'uelink-9.json'),
    JSON.stringify({
      steps: [
        { op: 'bp.edit', item: 0, phase: 'apply', state: 'ok', args: { path: '/Game/A', ops: [1] } },
        { op: 'bp.edit', item: 1, phase: 'apply', state: 'failed', args: { path: '/Game/B', ops: [1] } },
      ],
      batch: {
        list: [
          { path: '/Game/B', item: 1, state: 'failed' },
          { path: '/Game/A', item: 0, state: 'ok' },
        ],
      },
    }),
  )
  const r = await retryItems(root, 'uelink-9')
  assert.deepEqual(
    r.items.map((i: Record<string, unknown>) => i.path),
    ['/Game/B'],
  )
})

test('重做上一批：改好了却编不过的（onError=keep 留着改动）不再做一遍，不然节点加两份', async () => {
  const p = await fakeProject()
  const ue = await fakeUe(p, {
    reply: (op) => {
      // 能批量哪些按 PID 记住（这里都是本进程）：下面那条要 asset.delete，一起报
      if (op === 'info') return { ok: true, ops: ['job.start', 'job.wait'], batchOps: ['bp.edit', 'asset.delete'] }
      if (op === 'job.wait') return { ok: true, id: 'uelink-6', status: 'done', batch: { items: 1, ok: 1, list: [] } }
      return { ok: true, job: 'uelink-6' }
    },
  })
  const dir = path.join(p.root, 'Saved', 'UELink', 'jobs')
  await mkdir(dir, { recursive: true })
  const step = (item: number, state: string, name: string) => ({
    ...{ op: 'bp.edit', item, phase: 'apply', state },
    args: { path: `/Game/${name}`, ops: [{ op: 'add_node' }] },
    result: { tx: name, compile: { status: 'error' } },
  })
  const write = (steps: unknown[], list: unknown[]) =>
    writeFile(path.join(dir, 'uelink-5.json'), JSON.stringify({ steps, batch: { op: 'bp.edit', list } }))
  const broken = [step(0, 'ok', 'Broken'), { path: '/Game/Broken', item: 0, state: 'failed', error: '编译出错' }]
  const refused = [step(1, 'failed', 'Refused'), { path: '/Game/Refused', item: 1, state: 'failed', error: '没有图' }]
  const retry = () => runBatch('ue_blueprint', { action: 'edit', retry: 'uelink-5' }, userCtx(p))
  const say = (r: Awaited<ReturnType<typeof retry>>) => r.content.map((c) => (c as { text: string }).text).join('')

  await write([broken[0], refused[0]], [broken[1], refused[1]])
  assert.match(say(await retry()), /1 个上一批已经改了.*\/Game\/Broken/)
  const sent = ue.calls.filter((c) => c.op === 'bp.edit')
  assert.deepEqual(
    sent.map((c) => (c.args.items as { path: string }[]).map((x) => x.path)),
    [['/Game/Refused']],
  )
  // 只剩改过的：不发，也不能说「都成功了」
  await write([broken[0]], [broken[1]])
  const only = await retry()
  assert.ok(only.isError && !/都成功了/.test(say(only)))
  assert.equal(ue.calls.filter((c) => c.op === 'bp.edit').length, 1)
})

test('重做上一批：那一批做的不是这次写的动作就不重做，不能借 ue_get 重做一批删除', async () => {
  const p = await fakeProject()
  const ue = await fakeUe(p, {
    reply: (op) =>
      op === 'info' ? { ok: true, ops: ['job.start', 'job.wait'], batchOps: ['asset.delete', 'get'] } : { ok: true },
  })
  const dir = path.join(p.root, 'Saved', 'UELink', 'jobs')
  await mkdir(dir, { recursive: true })
  const step = { op: 'asset.delete', item: 0, phase: 'apply', state: 'failed', args: { path: '/Game/A' } }
  const list = [{ path: '/Game/A', item: 0, state: 'failed' }]
  await writeFile(
    path.join(dir, 'uelink-5.json'),
    JSON.stringify({ steps: [step], batch: { op: 'asset.delete', list } }),
  )
  for (const [tool, a] of [
    ['ue_get', { retry: 'uelink-5' }],
    ['ue_asset', { action: 'reimport', retry: 'uelink-5' }],
  ] as const) {
    const r = await runBatch(tool, a, userCtx(p))
    const text = r.content.map((c) => (c as { text: string }).text).join('')
    assert.ok(r.isError && /asset\.delete/.test(text) && /ue_asset.*retry=uelink-5/.test(text), text)
  }
  assert.equal(ue.calls.length, 0)
})

test('整批停下：撤不回来的说清楚还是改过的样子，不说「没有留下改动」', () => {
  assert.match(stoppedNote({ stopped: 'dryRun' }), /整批没有改/)
  assert.match(stoppedNote({ stopped: 'apply', rolledBack: 2 }), /已撤回改好的 2 个/)
  assert.match(stoppedNote({ stopped: 'apply', rolledBack: 1, cannotRollback: 3 }), /3 个改了但撤不回来/)
})

test('批量改属性的撤回：带改的时候那个世界，where 对不上跳过的不写回去', async () => {
  const step = (p: string, result: Record<string, unknown>): ReportStep => ({
    op: 'set',
    state: 'ok',
    phase: 'apply',
    args: { path: p, prop: 'HP' },
    result,
  })
  const file = await report([step('/Game/A', { prev: 1, value: 2 }), step('/Game/B', { prev: 9, skipped: true })])
  const u = await batchUndo('set', { report: file }, {}, 'pie1')
  assert.deepEqual(u.undo?.args, { items: [{ path: '/Game/A', prop: 'HP', value: 1 }], world: 'pie1', onError: 'keep' })
  assert.ok((await batchUndo('set', { report: file }, { array: 'add' })).noUndo)
})

after(cleanupFakes)

/** 2.28 的批量回包：没有 cannotRollback，撤不回来的写在每一项里（UELinkBatch.cpp 的 ItemState） */
const NO_ROLLBACK = '这一步不能自动回滚（没有撤销信息），改动还在'

test('2.28 批量改名、删除中途失败：已经写盘的要说出来，不说「没有留下改动」', () => {
  const list = [
    { path: '/Game/D', state: 'failed', error: '目标已存在' },
    { path: '/Game/A', state: 'ok', error: NO_ROLLBACK },
    { path: '/Game/B', state: 'ok', error: NO_ROLLBACK },
  ]
  const b = { op: 'asset.rename', items: 3, stopped: 'rolledBack', ok: 2, failed: 1, list }
  assert.match(stoppedNote(b), /2 个改了但撤不回来，已经写盘，不能用 action=revert/)
  assert.match(stoppedNote({ ...b, op: 'asset.delete' }), /2 个.*ue_undo/)
  // 撤回时报错的是 failed，也算还在
  const failed = [
    { path: '/Game/A', state: 'failed', error: '回滚失败：事务对不上（这个资源改动还在，用 asset.revert 放弃整包）' },
  ]
  assert.match(
    stoppedNote({ op: 'bp.edit', items: 1, stopped: 'rolledBack', failed: 1, list: failed }),
    /1 个改了但撤不回来/,
  )
  // 回包里的清单截短了，成功的排在后面先被截掉
  assert.match(stoppedNote({ ...b, items: 40, ok: 30, list: list.slice(0, 1) }), /30 个改了但撤不回来/)
})

test('2.28 改好了但编不过、又没撤回来：那一行只写「编译出错」，也要数进还在的', async () => {
  const step = (item: number, phase: string, state: 'ok' | 'failed', result?: Record<string, unknown>): ReportStep => ({
    ...{ op: 'bp.edit', item, phase, state },
    args: { path: `/Game/${item}` },
    result,
  })
  const file = await report([
    step(0, 'apply', 'ok', { tx: 'a' }),
    step(1, 'apply', 'ok', { tx: 'b', compile: { status: 'error' } }),
    step(1, 'undo', 'failed'),
    step(0, 'undo', 'ok'),
  ])
  const list = [
    { path: '/Game/1', item: 1, state: 'failed', error: '编译出错（1 个错误），详情见 report 里这一步的 compile' },
    { path: '/Game/0', item: 0, state: 'rolledBack' },
  ]
  const batch = { op: 'bp.edit', items: 2, stopped: 'rolledBack', failed: 1, rolledBack: 1, list }
  const o = await formatBatch({ id: 'uelink-7', status: 'failed', report: file, batch }, true)
  assert.equal(o.cannotRollback, 1)
  assert.match(String(o.stopped), /撤回了改好的 1 个；另有 1 个改了但撤不回来/)
})

test('汇总：没改到的、没跟着变的、漏给的参数都看得出来（以前是「3 个 ok」）', async () => {
  const step = (item: number, result: Record<string, unknown>, phase = 'apply'): ReportStep => ({
    ...{ op: 'bp.edit', item, phase, state: 'ok' },
    args: { path: `/Game/${item}` },
    result,
  })
  const alone = { prop: 'HP', prev: 1, value: 2, notPropagated: ['/Game/Child（自己改过这个值）'] }
  const file = await report([
    step(0, { tx: 'a', results: [{ count: 2, each: [alone, alone] }] }),
    // 最后统一编译时，这一步才是一行里显示的
    step(0, { compile: { status: 'ok' } }, 'compile'),
    step(1, { unchanged: true, results: [{ prop: 'HP', prev: 2, value: 2, unchanged: true }] }),
    step(2, { unchanged: true, results: [{ prop: 'HP', prev: 9, skipped: true }] }),
  ])
  const list = [0, 1, 2].map((item) => ({ path: `/Game/${item}`, item, state: 'ok', ...(item && { unchanged: true }) }))
  const batch = { op: 'bp.edit', items: 3, ok: 3, unchanged: 2, list }
  const o = await formatBatch({ id: 'uelink-7', status: 'done', report: file, batch }, true)
  assert.deepEqual([o.ok, o.unchanged], [3, 2])
  assert.deepEqual((o.lines as string[]).slice(1), [
    '/Game/1  ok（没有改动）',
    '/Game/2  ok（没有改动）  HP: 跳过（当前 9）',
  ])
  assert.match(String(o.notPropagated), /另有 1 处自己单独改过，没有跟着变.*\/Game\/Child/)
  // 撤回信息：只有真改了的那个
  const u = await batchUndo('bp.edit', { report: file })
  assert.deepEqual(u.undo?.args.items, [{ path: '/Game/0', tx: 'a' }])
  const none = await batchUndo('bp.edit', { report: await report([step(1, { unchanged: true })]) })
  assert.doesNotMatch(none.noUndo ?? '', /放弃改动/)

  const called = { item: 0, path: '/Game/SM_A', state: 'ok' }
  const calls = await report([step(0, { ms: 1, defaulted: ['LODCount'] })])
  const c = await formatBatch({ report: calls, batch: { op: 'editor.call', items: 1, ok: 1, list: [called] } }, true)
  assert.match((c.lines as string[])[0], /^\/Game\/SM_A {2}ok {2}没给、按零值跑的参数：LODCount/)
})

test('真没留下改动的照旧说没有：第一个就失败、2.29 里 where 对不上没改的', () => {
  const failed = { path: '/Game/A', state: 'failed', error: '找不到变量' }
  assert.match(stoppedNote({ stopped: 'rolledBack', items: 1, failed: 1, list: [failed] }), /没有留下改动/)
  const kept = { stopped: 'rolledBack', items: 2, failed: 1, ok: 1, list: [failed, { path: '/Game/B', state: 'ok' }] }
  assert.match(stoppedNote(kept), /没有留下改动/)
})

test('批量回包：P4 没登记上、没留成备份、和别的对话混在一起，都要让 Agent 看到', async () => {
  const files = Array.from({ length: 30 }, (_, i) => `D:/G/Content/${i}.uasset`)
  const o = await formatBatch(
    {
      id: 'uelink-8',
      status: 'done',
      batch: { op: 'asset.delete', items: 1, ok: 1, list: [{ path: '/Game/A', state: 'ok' }] },
      vcs: { ok: false, verb: 'delete', files, error: 'Perforce password invalid' },
      backupNote: '这几个太大没有备份：Big.uasset',
      warning: '混在一起'.repeat(500),
      note: '这一版 UELink 不检查顶掉的连线',
    },
    true,
  )
  assert.deepEqual(o.vcs, { ok: false, verb: 'delete', files: 30, error: 'Perforce password invalid' })
  assert.match(String(o.backupNote), /Big\.uasset/)
  assert.match(String(o.note), /不检查/)
  // 提醒再长也不能把回包撑爆
  assert.ok(String(o.warning).length <= 501)
})

test('重做上一批时写了 dryRun：发给 UE 的也要是演练，不能真删', async () => {
  const p = await fakeProject()
  const ue = await fakeUe(p, {
    reply: (op) => {
      if (op === 'info') return { ok: true, ops: ['job.start', 'job.wait'], batchOps: ['asset.delete'] }
      if (op === 'job.wait')
        return { ok: true, id: 'uelink-6', status: 'done', batch: { items: 1, dryRunOk: 1, list: [] } }
      return { ok: true, job: 'uelink-6' }
    },
  })
  const dir = path.join(p.root, 'Saved', 'UELink', 'jobs')
  await mkdir(dir, { recursive: true })
  const args = { path: '/Game/A' }
  await writeFile(
    path.join(dir, 'uelink-5.json'),
    JSON.stringify({
      steps: [{ op: 'asset.delete', item: 0, phase: 'apply', state: 'failed', args }],
      batch: { op: 'asset.delete', list: [{ path: '/Game/A', item: 0, state: 'failed' }] },
    }),
  )
  await runBatch('ue_asset', { action: 'delete', retry: 'uelink-5', dryRun: true }, userCtx(p))
  const sent = ue.calls.find((c) => c.op === 'asset.delete')
  assert.deepEqual(sent?.args.items, [args])
  assert.equal(sent?.args.dryRun, true)
})
