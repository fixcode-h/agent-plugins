// 改之前一次占住一批包：P4 落后的合起来问。用法（在仓库根）：node scripts/test.mjs ue server/safety/owners.test.ts
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import type { OpCtx } from '../ops.ts'
import { cleanupFakes, fakeProject, fakeUe } from '../test-kit/fake-ue.ts'
import { claimAll, ownerOf } from './owners.ts'

// 每个问到的文件都说「本地 #1、库里 #2，没法合并」的 p4；每次调用记一行参数个数。test-kit/fake-p4.ts 那份里没有落后的
const base = mkdtempSync(path.join(tmpdir(), 'ue-stale-p4-'))
const log = path.join(base, 'calls.log')
process.env.AGENT_PANEL_DATA = path.join(base, 'panel')
process.env.PATH = `${path.join(base, 'bin')}${path.delimiter}${process.env.PATH}`
mkdirSync(path.join(base, 'bin'))
writeFileSync(
  path.join(base, 'bin', 'p4.mjs'),
  `import { appendFileSync } from 'node:fs'
const args = process.argv.slice(2)
const files = args.filter((x) => x.endsWith('.uasset'))
if (args.includes('fstat')) {
  appendFileSync(${JSON.stringify(log)}, files.length + '\\n')
  for (const f of files)
    console.log(['clientFile ' + f, 'headAction edit', 'headType binary+l', 'headRev 2', 'haveRev 1'].map((x) => '... ' + x).join('\\n') + '\\n')
}
`,
)
writeFileSync(path.join(base, 'bin', 'p4'), `#!/bin/sh\nexec "${process.execPath}" "${base}/bin/p4.mjs" "$@"\n`, {
  mode: 0o755,
})

after(async () => {
  await cleanupFakes()
  rmSync(base, { recursive: true, force: true })
})

const skip = process.platform === 'win32' ? '假 p4 是 shell 脚本' : false

test(
  '一批里落后的合成一张卡、分块问 P4：以前每个资源查一次、弹一张；一条命令全带上在 Windows 上又放不下',
  { skip },
  async () => {
    const p = { ...(await fakeProject('owners-1')), vcs: 'p4' as const }
    const { card, calls } = await fakeUe(p, { reply: () => ({ ok: true, items: [] }) })
    const packages = Array.from({ length: 150 }, (_, i) => `/Game/T_${i}`)
    for (const x of packages) writeFileSync(path.join(p.root, 'Content', `${x.slice('/Game/'.length)}.uasset`), '')
    const asked: string[] = []
    const ctx = (allow: boolean): OpCtx => ({
      project: p,
      actor: { kind: 'agent', taskId: 'me' },
      confirm: async (req) => {
        asked.push(String(req.detail))
        return { allow } as Awaited<ReturnType<NonNullable<OpCtx['confirm']>>>
      },
    })
    // 拒绝：一个都不占，不然别的对话会被说成「正被另一个对话修改」
    await assert.rejects(claimAll(ctx(false), card, packages))
    assert.equal(ownerOf(p, packages[0]), undefined)
    assert.equal(asked.length, 1)
    // 只列前 20 个加总数：几百行的卡片看不到下面的「允许 / 拒绝」
    assert.match(asked[0], /T_0\.uasset：本地 #1，P4 上最新 #2[^]*T_19\.uasset[^\n]*\n共 150 个，只列前 20 个\n/)
    assert.doesNotMatch(asked[0], /T_20\.uasset/)
    assert.deepEqual(readFileSync(log, 'utf8').trim().split('\n'), ['100', '50'])
    assert.deepEqual(await claimAll(ctx(true), card, packages), packages)
    assert.equal(ownerOf(p, packages[149]), 'me')
    // 没有别的对话占着的，不用问 UE
    assert.equal(calls.length, 0)
    // 已经是自己的：不再查、不再问，也不算这次新占的（失败时不能放开）
    assert.deepEqual(await claimAll(ctx(true), card, packages), [])
    assert.equal(asked.length, 2)
  },
)
