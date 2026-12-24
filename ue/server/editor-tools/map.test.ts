// 开 PIE 的时限：UELink 2.29 起在启动请求里先编译蓝图，按平常的 30 秒会报失败，而编辑器编完照样进了 PIE。
// 用法（在仓库根）：node scripts/test.mjs ue server/editor-tools/map.test.ts
import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { cleanupFakes, fakeProject, fakeUe, userCtx } from '../test-kit/fake-ue.ts'
import { startPie } from './map.ts'

after(cleanupFakes)

/** 收到启动后过 ms 毫秒 PIE 世界才出来的编辑器 */
async function editor(ms: number) {
  const p = await fakeProject()
  let at = Infinity
  const ue = await fakeUe(p, {
    reply: (op, args) => {
      if (op === 'info')
        return {
          ok: true,
          ops: [],
          worlds: Date.now() >= at ? [{ id: 'pie0', type: 'pie', netMode: 'standalone' }] : [],
        }
      if (op === 'pie' && args.action === 'start') at = Date.now() + ms
      return { ok: true }
    },
  })
  return { ctx: userCtx(p), ...ue }
}

test('启动请求按 timeoutMs 等，不写时给够编译蓝图的时间', async () => {
  const e = await editor(0)
  const left = async (a: Record<string, unknown>) => {
    const t0 = Date.now()
    await startPie(e.ctx, { map: '', ...a })
    return e.calls.filter((c) => c.op === 'pie').at(-1)!.expiresAt! - t0
  }
  assert.ok((await left({})) >= 119000)
  const again = await editor(0)
  const t0 = Date.now()
  await startPie(again.ctx, { timeoutMs: 180000 })
  const at = again.calls.find((c) => c.op === 'pie')!.expiresAt! - t0
  assert.ok(at >= 179000 && at < 190000, String(at))
})

test('时限在启动请求里用掉了，也至少再等几秒 PIE 世界，不马上说没起来', async () => {
  const e = await editor(1500)
  const r = await startPie(e.ctx, { timeoutMs: 1000 })
  assert.equal(r.ready, true)
})
