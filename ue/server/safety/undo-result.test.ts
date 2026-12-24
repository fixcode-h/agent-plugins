// 撤回资源、蓝图改动的结果：要不要再存一次、用户自己按过 Ctrl+Z 的不算没撤成，单个和批量都走真的 undo。
// 用法（在仓库根）：node scripts/test.mjs ue server/safety/undo-result.test.ts
import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import { after, test } from 'node:test'
import { undo } from '../actions.ts'
import { readHistory, record } from '../history.ts'
import { cleanupFakes, fakeProject, fakeUe, userCtx } from '../test-kit/fake-ue.ts'
import type { UeProject } from '../types.ts'

after(cleanupFakes)

const GONE = '这一步已经撤掉了（用户在编辑器里按过 Ctrl+Z，或者撤回过），不用再撤'

/** 一条能撤回的改动；args 不给是单个 */
const edited = (p: UeProject, args: Record<string, unknown> = { tx: 'AB12CD34', path: '/Game/BP_A.BP_A' }) =>
  record(p.id, {
    ...{ actor: { kind: 'user' }, pid: process.pid, op: 'bp.edit', summary: '', ok: true },
    undo: { op: 'asset.undo', args },
  })

const undoWith = async (reply: Record<string, unknown>) => {
  const p = await fakeProject()
  await fakeUe(p, { reply: (op) => (op === 'asset.undo' ? reply : { ok: true, worlds: [] }) })
  const it = await edited(p)
  const res = await undo(userCtx(p), it.id).catch((e: Error) => e)
  return { res, history: await readHistory(p.id) }
}

test('撤回之前存过盘的：说要再存哪几个；旧 UELink 不带 needSave 时照旧什么都不加', async () => {
  const saved = await undoWith({ ok: true, undone: true, needSave: true, dirtied: ['/Game/BP_A', '/Game/BP_Child'] })
  assert.deepEqual((saved.res as { needSavePackages?: string[] }).needSavePackages, ['/Game/BP_A', '/Game/BP_Child'])
  for (const extra of [{ needSave: false }, {}]) {
    const plain = await undoWith({ ok: true, undone: true, dirtied: ['/Game/BP_A'], ...extra })
    assert.equal('needSavePackages' in plain.res, false)
    assert.ok(plain.history[0].undone)
  }
})

test('用户自己按过 Ctrl+Z：标成已撤回，不留一条失败的记录；别的报错照旧', async () => {
  const gone = await undoWith({ ok: false, error: GONE })
  assert.equal((gone.res as { alreadyUndone?: boolean }).alreadyUndone, true)
  assert.ok(gone.history[0].undone)
  assert.equal(gone.history.length, 1)
  const blocked = await undoWith({ ok: false, error: '这一步不在撤销栈顶：之后编辑器里又有别的修改' })
  assert.match(String(blocked.res), /不在撤销栈顶/)
  assert.deepEqual(
    blocked.history.map((i) => [i.ok, !!i.undone]),
    [
      [true, false],
      [false, false],
    ],
  )
})

test('只撤掉了一部分：报错里带上撤掉的那部分还要再存', async () => {
  const half = await undoWith({ ok: false, error: '编辑器拒绝了撤销', undone: false, needSave: true })
  assert.match(String(half.res), /编辑器拒绝了撤销\n.*要再保存一次：\/Game\/BP_A$/)
  assert.ok(!half.history[0].undone)
})

test('一批里有用户自己撤掉的：不算没撤成；真有撤不回的只报那几个，撤成的照样说要再存', async () => {
  const p = await fakeProject()
  const report = path.join(p.root, 'uelink-3.json')
  const states: Record<string, { error?: string; needSave?: boolean }> = {}
  await fakeUe(p, {
    reply: (op) => {
      if (op === 'info') return { ok: true, worlds: [], ops: ['job.start', 'job.wait'], batchOps: ['asset.undo'] }
      if (op === 'asset.undo') return { ok: true, job: 'uelink-3' }
      const list = Object.entries(states).map(([name, s], item) => ({
        ...{ path: `/Game/${name}`, item, state: s.error ? 'failed' : 'ok', error: s.error },
      }))
      const failed = list.filter((x) => x.error).length
      // 回包里的清单会截短，只有结果文件里那份是全的
      const batch = { op: 'asset.undo', items: list.length, failed, list: list.slice(0, 1) }
      return { ok: true, id: 'uelink-3', status: 'done', report, batch }
    },
  })
  const run = async (s: typeof states) => {
    for (const k of Object.keys(states)) delete states[k]
    Object.assign(states, s)
    const steps = Object.entries(s).map(([name, x], item) => ({
      ...{ op: 'asset.undo', item, phase: 'apply', state: x.error ? 'failed' : 'ok', error: x.error },
      args: { path: `/Game/${name}`, tx: name },
      result: { needSave: !!x.needSave },
    }))
    const list = steps.map((x) => ({ path: x.args.path, item: x.item, state: x.state, error: x.error }))
    await writeFile(report, JSON.stringify({ steps, batch: { op: 'asset.undo', items: list.length, list } }))
    const it = await edited(p, { items: list.map((x) => ({ path: x.path, tx: 't' })), onError: 'keep' })
    const res = await undo(userCtx(p), it.id).catch((e: Error) => e)
    return { res, undone: !!(await readHistory(p.id)).find((x) => x.id === it.id)?.undone }
  }
  const mixed = await run({ A: { error: GONE }, B: { error: GONE }, C: { needSave: true }, D: {} })
  assert.ok(mixed.undone)
  assert.deepEqual((mixed.res as { needSavePackages?: string[] }).needSavePackages, ['/Game/C'])
  const bad = await run({ A: { error: GONE }, B: { error: '编辑器拒绝了撤销' }, C: { needSave: true } })
  assert.ok(!bad.undone)
  assert.match(String(bad.res), /3 项里有 1 项没撤回：\n\/Game\/B: 编辑器拒绝了撤销\n.*要再保存一次：\/Game\/C$/)
  assert.ok((await run({ A: { error: GONE }, B: { error: GONE } })).undone)
})
