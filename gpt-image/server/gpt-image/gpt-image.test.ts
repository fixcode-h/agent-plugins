import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { buildPrompt, checkBrief, clampCount, describeAspect, lintBrief } from './brief.ts'
import { ConvBook } from './convs.ts'
import { BridgeError, convIdOf, laneOf, overallPercent, parseRetryMs } from './host.ts'
import { placeExtension } from './extension-files.ts'
import { bundledSkills, servableImage } from './routes.ts'
import { saveAttachments, saveImages } from './save.ts'
import { attachmentKind } from '../../shared/gpt-image/types.ts'

const good = {
  user_request: '画个药水瓶图标',
  purpose: '游戏背包里的道具图标，显示 128px',
  prompt: '纯色浅灰背景中央一个圆肚玻璃药水瓶，红色液体占瓶身三分之二，软木塞，正面略俯视，主体占画面七成，柔和顶光',
  style: '低多边形卡通，赛璐璐两阶着色，深棕细描边，暖橙主色',
  aspect_ratio: '1:1',
  surface: '玻璃瓶身光滑、有小而亮的高光；软木塞哑光',
}

test('需求单：没参考图时 surface 必填；照参考图出图只要原话，prompt 只写不同的地方', () => {
  assert.match(lintBrief({ ...good, surface: '' }).errors.join('\n'), /surface/)
  const match = { user_request: '照这张图再出一张', reference_images: ['a.png'] }
  assert.deepEqual(lintBrief(match).errors, [])
  const p = buildPrompt({ ...match, prompt: '把剑换成斧头' })
  assert.match(p, /照着附件参考图/)
  assert.match(p, /与参考图不同的地方.*斧头/)
  // style：只取画风，内容照需求单走，surface 可以不填
  const style = { ...good, surface: '', reference_images: ['a.png'], reference_mode: 'style' }
  assert.deepEqual(lintBrief(style).errors, [])
  assert.match(buildPrompt(style), /只取它的画风/)
  assert.match(lintBrief({ ...match, reference_mode: 'copy' }).errors.join('\n'), /reference_mode/)
})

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
  assert.equal(laneOf({ site: 'gemini', newChat: true }), 'gemini')
})

test('对话归属：只能用自己开过的 ChatGPT 对话，记录能存盘读回', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'gi-conv-'))
  const book = new ConvBook(dir)
  assert.deepEqual(book.resolve('t1', {}), { newChat: true })
  assert.throws(() => book.resolve('t1', {}, true), /还没有用 GPT 生过图/)
  book.remember('t1', { conversationUrl: 'https://chatgpt.com/c/conv-aaaa1111' }, '药水')
  assert.deepEqual(book.resolve('t1', {}), { conversationUrl: 'https://chatgpt.com/c/conv-aaaa1111' })
  assert.throws(() => book.resolve('t2', { conversation: 'conv-aaaa1111' }), /不是你（这个对话 \/ 这个接入方）开的/)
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

test('包里的技能：按 skills/<分类>/<名字>/SKILL.md 列出，说明取 frontmatter（CRLF 也认）', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'gi-skills-'))
  mkdirSync(path.join(root, 'art', 'b-skill'), { recursive: true })
  mkdirSync(path.join(root, 'art', 'a-skill'), { recursive: true })
  mkdirSync(path.join(root, 'art', 'no-md'), { recursive: true })
  writeFileSync(path.join(root, 'art', 'b-skill', 'SKILL.md'), '---\r\nname: b-skill\r\ndescription: 乙\r\n---\r\n')
  writeFileSync(path.join(root, 'art', 'a-skill', 'SKILL.md'), '---\nname: a-skill\ndescription: 甲\n---\n')
  assert.deepEqual(
    bundledSkills(root).map((s) => [s.name, s.description]),
    [
      ['a-skill', '甲'],
      ['b-skill', '乙'],
    ],
  )
  // 真实的包：两个技能都在
  const real = bundledSkills(path.join(import.meta.dirname, '../../skills')).map((s) => s.name)
  assert.deepEqual(real, ['gpt-image', 'material-from-reference'])
})

test('replaceDir：升级时旧版多出来的文件不留', async () => {
  const { replaceDir } = await import('./extension-files.ts')
  const root = mkdtempSync(path.join(os.tmpdir(), 'gi-ext-'))
  const src = path.join(root, 'src')
  const dir = path.join(root, 'ext')
  mkdirSync(src)
  mkdirSync(dir)
  writeFileSync(path.join(src, 'manifest.json'), '{"version":"2"}')
  writeFileSync(path.join(dir, 'manifest.json'), '{"version":"1"}')
  writeFileSync(path.join(dir, 'stale.js'), 'old')
  replaceDir(src, dir)
  assert.equal(readFileSync(path.join(dir, 'manifest.json'), 'utf8'), '{"version":"2"}')
  assert.equal(existsSync(path.join(dir, 'stale.js')), false)
  assert.equal(existsSync(dir + '.new') || existsSync(dir + '.old'), false)
})

test('Blender 模型：要模型时提示词末尾加要求；附件存在第一张图旁边、同名换扩展名，名字里的路径不信任', () => {
  assert.doesNotMatch(buildPrompt(good), /Blender/)
  const p = buildPrompt({ ...good, blender_model: true })
  assert.match(p, /\.blend 文件/)
  assert.match(p, /UV/)
  assert.match(
    buildPrompt({ raw: true, prompt: '把刚才那张做成模型', blender_model: true }),
    /^把刚才那张做成模型\n另外/,
  )

  const dir = mkdtempSync(path.join(os.tmpdir(), 'gi-att-'))
  const img = path.join(dir, '20261209_potion.png')
  writeFileSync(img, 'x')
  const opts = { dir, cwd: dir, name: 'potion', metadata: false as const }
  const files = [
    { name: '../../evil/Potion.blend', base64: Buffer.from('BLENDER').toString('base64') },
    { name: 'Potion.blend', base64: Buffer.from('B2').toString('base64') },
  ]
  const saved = saveAttachments(files, opts, img)
  assert.equal(saved[0].path, path.join(dir, '20261209_potion.blend'))
  assert.equal(saved[1].path, path.join(dir, '20261209_potion_2.blend'))
  assert.equal(saved[0].name, 'Potion.blend')
  assert.equal(readFileSync(saved[0].path, 'utf8'), 'BLENDER')
  // 没有图时按时间_名字存进默认目录
  const alone = saveAttachments([{ name: 'kit.zip', base64: 'AA==' }], opts)
  assert.match(path.basename(alone[0].path), /^\d{8}_\d{6}_potion\.zip$/)

  assert.equal(attachmentKind('a.BLEND'), 'blend')
  assert.equal(attachmentKind('a.glb'), '3d')
  assert.equal(attachmentKind('a.zip'), 'archive')
  assert.equal(attachmentKind('a.py'), 'other')
})
