import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ConvPool } from './conv-pool.ts'

test('ConvPool：同一调用方复用对话，忙时才开新的，不超过上限', async () => {
  const pool = new ConvPool(() => 2)
  const a = await pool.acquire('d1')
  assert.equal(a.conversation, undefined)
  a.release('c1')
  // 空闲的 c1 被复用
  const b = await pool.acquire('d1')
  assert.equal(b.conversation, 'c1')
  // c1 在忙：开第二个新对话
  const c = await pool.acquire('d1')
  assert.equal(c.conversation, undefined)
  // 到上限：等着，c 用完交回 c2 后拿到 c2
  let got: string | undefined
  const d = pool.acquire('d1').then((l) => ((got = l.conversation), l))
  await new Promise((r) => setTimeout(r, 10))
  assert.equal(got, undefined)
  c.release('c2')
  assert.equal((await d).conversation, 'c2')
})

test('ConvPool：不同调用方各用各的；失败的对话丢掉', async () => {
  const pool = new ConvPool(() => 1)
  const a = await pool.acquire('d1')
  a.release('c1')
  const x = await pool.acquire('d2')
  assert.equal(x.conversation, undefined)
  const b = await pool.acquire('d1')
  assert.equal(b.conversation, 'c1')
  b.release(undefined, true)
  const c = await pool.acquire('d1')
  assert.equal(c.conversation, undefined)
})
