// 保存前编译还没等到结果时，等的人要知道 UE 卡在哪：以前只留作业号，停在断点上时 ue_save 永远只说「还在编译」。
// 用法（在仓库根）：node scripts/test.mjs ue server/bp-check/compile-before-save.test.ts
import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { saveAndWait, savePackages } from '../safety/save.ts'
import { cleanupFakes, fakeProject, fakeUe, userCtx } from '../test-kit/fake-ue.ts'
import { gateOfJob } from './compile-before-save.ts'

after(cleanupFakes)

test('还在编又问不到进度：把原因和作业号一起带回去', async () => {
  const stuck = 'UE 停在断点 A.cpp:12，先 continue'
  assert.deepEqual(await gateOfJob(['/Game/A'], { job: 'uelink-3', status: 'running', stuck }), {
    ok: false,
    job: 'uelink-3',
    stuck,
  })
  assert.deepEqual(await gateOfJob(['/Game/A'], { job: 'uelink-3', status: 'running' }), { ok: false, job: 'uelink-3' })
})

test('保存时编译停在断点上：ue_save 和网页等满时都说出卡在哪，不只剩一句「还在编译」', async () => {
  const p = await fakeProject()
  await fakeUe(p, {
    reply: (op) => {
      if (op === 'info') return { ok: true, ops: ['job.start', 'job.wait'], batchOps: ['bp.compile'] }
      return op === 'bp.compile' ? { ok: true, job: 'uelink-3' } : undefined
    },
  })
  const r = await savePackages(userCtx(p), ['/Game/A'])
  assert.ok(r.state === 'compiling' && r.job === 'uelink-3' && /没有回应/.test(r.stuck ?? ''), JSON.stringify(r))
  await assert.rejects(() => saveAndWait(userCtx(p), ['/Game/A'], {}, 1), /没有保存[^\n]*\n.*没有回应/)
})
