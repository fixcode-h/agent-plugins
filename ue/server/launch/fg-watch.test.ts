// 前台起来了、后台却关不掉（里面有没保存的、没回应）：不能每 3 秒追着问一次，保存好以后又要还能自动关上。
// 用法（在仓库根）：node scripts/test.mjs ue server/launch/fg-watch.test.ts
import assert from 'node:assert/strict'
import { rm } from 'node:fs/promises'
import path from 'node:path'
import { after, afterEach, mock, test } from 'node:test'
import { setImmediate as turn } from 'node:timers/promises'
import { backgroundState } from '../editor.ts'
import { liveCards } from '../instances.ts'
import { cleanupFakes, fakeProcess, fakeProject, fakeUe } from '../test-kit/fake-ue.ts'
import { stopAllForegroundWatches, watchForeground } from './fg-watch.ts'

afterEach(() => mock.timers.reset())
after(async () => {
  stopAllForegroundWatches()
  await cleanupFakes()
})

const pass = async (ms: number) => {
  mock.timers.tick(ms)
  await settle()
}

/** 等一轮检查里的读名片做完（真的磁盘读写，不受假时钟管） */
const settle = async () => {
  const end = performance.now() + 100
  while (performance.now() < end) await turn()
}

test('关不成以后半分钟才再试一次，关成了就不再盯', async () => {
  const p = await fakeProject()
  await fakeUe(p, { kind: 'background', pid: fakeProcess().pid, reply: () => ({ ok: true }) })
  await fakeUe(p, { kind: 'editor', reply: () => ({ ok: true }) })
  let tries = 0
  let ok = false
  mock.timers.enable({ apis: ['setTimeout'] })
  watchForeground(p, async () => {
    tries++
    if (!ok) throw new Error('有没保存的')
  })
  await pass(3000)
  assert.equal(tries, 1)
  for (let i = 0; i < 9; i++) await pass(3000)
  assert.equal(tries, 1)
  await pass(3000)
  assert.equal(tries, 2)
  ok = true
  await pass(30000)
  assert.equal(tries, 3)
  await pass(60000)
  assert.equal(tries, 3)
})

test('前台起来了后台关不掉：原因挂在目标小块上，前台又关了就不再挂着', async () => {
  const p = await fakeProject('p2')
  const items = [{ package: '/Game/A' }]
  await fakeUe(p, { kind: 'background', bridge: '2.28.0', pid: fakeProcess().pid, reply: () => ({ ok: true, items }) })
  const fg = await fakeUe(p, { kind: 'editor', reply: () => ({ ok: true }) })
  const state = async () => backgroundState(p, await liveCards(p.root))
  mock.timers.enable({ apis: ['setTimeout'] })
  assert.equal((await state()).error, undefined)
  await pass(3000)
  assert.match((await state()).error ?? '', /\/Game\/A/)
  // 用户关了前台：不用再关后台了，红着的那句也该没了
  await rm(path.join(p.root, 'Saved', 'UELink', 'instances', `${fg.card.pid}.json`))
  await pass(30000)
  for (let i = 0; i < 5; i++) await pass(3000)
  assert.equal((await state()).error, undefined)
  assert.equal((await state()).running, true)
})
