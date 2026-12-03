import assert from 'node:assert/strict'
import test from 'node:test'
import { sheetSource } from './sources.ts'

const plan = {
  sheets: [
    { title: '框体', parts: [{ name: '主面板', look: 'panel' }] },
    { title: '按钮', parts: [{ name: '主按钮', look: 'button' }] },
    { title: '格子', parts: [{ name: '格子', look: 'slot' }] },
  ],
  background: 'hall',
}

test('部件图：第一张和背景图先出，其余几张带上第一张当样式参考，同时出的不超过并发上限', async () => {
  const calls: { prompt: string; refs: string[] }[] = []
  let running = 0
  let peak = 0
  let n = 0
  const out = await sheetSource('generated')!.sheets({
    template: '/t/tpl.png',
    web: false,
    plan,
    concurrency: 2,
    generate: async (prompt, refs) => {
      calls.push({ prompt, refs })
      running++
      peak = Math.max(peak, running)
      await new Promise((r) => setTimeout(r, 20))
      running--
      return Buffer.from('x')
    },
    store: async () => ({ file: `f${++n}.png`, width: 10, height: 10 }),
    pathOf: (f) => `/img/${f}`,
    signal: new AbortController().signal,
  })
  assert.deepEqual(
    out.map((s) => s.id),
    ['sheet-parts-1', 'sheet-parts-2', 'sheet-parts-3', 'sheet-background'],
  )
  assert.ok(peak <= 2, `同时出了 ${peak} 张`)
  const first = out[0]
  for (const s of out.slice(1, 3)) {
    const c = calls.find((x) => x.prompt === s.prompt)!
    assert.deepEqual(c.refs, ['/t/tpl.png', `/img/${first.file}`])
    assert.match(c.prompt, /SECOND attached image is another parts sheet/)
  }
  assert.deepEqual(calls.find((x) => x.prompt === out[0].prompt)!.refs, ['/t/tpl.png'])
  assert.ok(out.every((s) => s.prompt))
})
