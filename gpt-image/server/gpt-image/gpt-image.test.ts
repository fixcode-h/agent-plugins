import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { buildPrompt, checkBrief, clampCount, describeAspect, lintBrief } from './brief.ts'
import { ConvBook } from './convs.ts'
import { BridgeError, convIdOf, laneOf, overallPercent, parseRetryMs } from './host.ts'
import { placeExtension } from './extension-files.ts'
import { servableImage } from './routes.ts'
import { saveImages } from './save.ts'

const good = {
  user_request: '画个药水瓶图标',
  purpose: '游戏背包里的道具图标，显示 128px',
  prompt: '纯色浅灰背景中央一个圆肚玻璃药水瓶，红色液体占瓶身三分之二，软木塞，正面略俯视，主体占画面七成，柔和顶光',
  style: '低多边形卡通，赛璐璐两阶着色，深棕细描边，暖橙主色',
  aspect_ratio: '1:1',
}

test('需求单：齐全的能过，缺必填项、照抄原话的退回（不发送）', () => {
  assert.deepEqual(lintBrief(good).errors, [])
  assert.ok(buildPrompt(good).includes('游戏背包里的道具图标'))
  const bad = lintBrief({ ...good, style: '', aspect_ratio: '宽屏' }).errors.join('\n')
  assert.match(bad, /style/)
  assert.match(bad, /aspect_ratio/)
  assert.throws(
    () => checkBrief({ ...good, prompt: '画个药水瓶图标' }),
    (e: BridgeError) => e.code === 'bad-prompt',
  )
  assert.equal(clampCount(9), 4)
  assert.match(describeAspect('16:9'), /最接近的横版/)
})

test('总进度只按阶段算、额度恢复时间能认出小时和分钟', () => {
  assert.equal(overallPercent({ phase: 'queued' }), 0)
  assert.equal(overallPercent({ phase: 'generate', percent: 50 }), 50)
  assert.equal(overallPercent({ phase: 'fetch' }), 96)
  assert.equal(parseRetryMs('请在 2 小时 30 分钟后再试'), 2.5 * 3600_000)
  assert.equal(parseRetryMs('看不懂'), 10 * 60_000)
  assert.equal(convIdOf('https://chatgpt.com/c/abc-123?x=1'), 'abc-123')
  assert.equal(laneOf({ newChat: true }), undefined)
  assert.equal(laneOf({ conversationUrl: 'https://chatgpt.com/c/abc' }), 'conv:abc')
})

test('对话归属：只能用自己开过的 ChatGPT 对话，记录能存盘读回', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'gi-conv-'))
  const book = new ConvBook(dir)
  assert.deepEqual(book.resolve('t1', {}), { newChat: true })
  assert.throws(() => book.resolve('t1', {}, true), /还没有用 GPT 生过图/)
  book.remember('t1', { conversationUrl: 'https://chatgpt.com/c/conv-aaaa1111' }, '药水')
  assert.deepEqual(book.resolve('t1', {}), { conversationUrl: 'https://chatgpt.com/c/conv-aaaa1111' })
  assert.throws(() => book.resolve('t2', { conversation: 'conv-aaaa1111' }), /不是这个面板对话开的/)
  assert.equal(new ConvBook(dir).list('t1').current, 'conv-aaaa1111')
})

test('扩展放进数据目录并写配对文件；存下的图带生成记录才给页面看', () => {
  const pkg = mkdtempSync(path.join(os.tmpdir(), 'gi-pkg-'))
  const data = mkdtempSync(path.join(os.tmpdir(), 'gi-data-'))
  const ext = path.join(pkg, 'extension')
  mkdirSync(ext)
  writeFileSync(path.join(ext, 'manifest.json'), JSON.stringify({ version: '1.0.0' }))
  const dir = placeExtension(pkg, data, { token: 'tok', port: 17871 })
  assert.deepEqual(JSON.parse(readFileSync(path.join(dir, 'pairing.json'), 'utf8')), { token: 'tok', port: 17871 })

  const out = mkdtempSync(path.join(os.tmpdir(), 'gi-out-'))
  const png = Buffer.from('89504e470d0a1a0a', 'hex')
  const [f] = saveImages([{ mime: 'image/png', base64: png.toString('base64') }], {
    dir: out,
    cwd: out,
    name: '药水瓶',
    metadata: { tool: 'generate', prompt: 'x' },
  })
  assert.ok(servableImage(f.path))
  const stray = path.join(out, 'other.png')
  writeFileSync(stray, png)
  assert.equal(servableImage(stray), false)
})
