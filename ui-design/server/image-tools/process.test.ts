import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { blank, decodePng, encodePng, paste, type Img } from '../image.ts'
import { DesignImage, type Design } from '../../shared/design.ts'
import { ImageProcessInput } from '../../shared/image-tools/schema.ts'
import { lanczosResize, sharpenAlphaAware } from './resample.ts'
import { displaySizeAfter, processImageFile, resizeImage, trimImage, upscaleImage } from './process.ts'
import { processDesignImage } from './design-image.ts'

const px = (img: Img, x: number, y: number) => [
  ...img.data.subarray((y * img.width + x) * 4, (y * img.width + x) * 4 + 4),
]

/** 100×60 的透明底，(20,10) 起 30×20 是一块不透明的红色 */
function icon() {
  const img = blank(100, 60)
  paste(img, blank(30, 20, [220, 30, 30, 255]), 20, 10)
  return img
}

test('lanczosResize：纯色放大缩小颜色不变，尺寸精确', () => {
  const src = blank(37, 23, [40, 120, 200, 255])
  for (const [w, h] of [
    [111, 69],
    [10, 7],
    [37, 50],
  ]) {
    const out = lanczosResize(src, w, h)
    assert.equal(out.width, w)
    assert.equal(out.height, h)
    assert.deepEqual(px(out, Math.floor(w / 2), Math.floor(h / 2)), [40, 120, 200, 255])
    assert.deepEqual(px(out, 0, 0), [40, 120, 200, 255])
  }
})

test('lanczosResize：透明图标放大后边缘不发黑（颜色按透明度预乘）', () => {
  const out = lanczosResize(icon(), 300, 180)
  // 红块的边缘一圈：只要不是全透明，颜色都还是红的，不会被透明像素的黑色拉暗
  for (let x = 50; x < 160; x++) {
    const [r, g, b, a] = px(out, x, 29)
    if (a > 20) assert.ok(r > 180 && g < 80 && b < 80, `(${x},29) = ${[r, g, b, a]}`)
  }
  // 远离红块的地方仍然全透明
  assert.equal(px(out, 5, 5)[3], 0)
})

test('lanczosResize：缩小时把细条纹平均掉，不出摩尔纹', () => {
  const src = blank(64, 4)
  for (let x = 0; x < 64; x++)
    for (let y = 0; y < 4; y++) src.data.set(x % 2 ? [255, 255, 255, 255] : [0, 0, 0, 255], (y * 64 + x) * 4)
  const out = lanczosResize(src, 8, 1)
  for (let x = 1; x < 7; x++) assert.ok(Math.abs(px(out, x, 0)[0] - 128) < 20, `x=${x}: ${px(out, x, 0)}`)
})

test('sharpenAlphaAware：透明图标边缘不会被提亮出白边', () => {
  const img = icon()
  const out = sharpenAlphaAware(img, 0.6)
  // 红块是纯色：只拿不透明邻居算模糊，边缘一圈颜色不变
  assert.deepEqual(px(out, 20, 10), [220, 30, 30, 255])
  assert.deepEqual(px(out, 49, 29), [220, 30, 30, 255])
  assert.equal(px(out, 19, 10)[3], 0)
})

test('upscaleImage：按倍数放大，超过上限报中文原因', () => {
  const out = upscaleImage(icon(), 2)
  assert.equal(out.width, 200)
  assert.equal(out.height, 120)
  assert.throws(() => upscaleImage(blank(2000, 10), 4), /超过了 4096/)
})

test('resizeImage：尺寸一样时提示，不出一版一模一样的', () => {
  assert.throws(() => resizeImage(icon(), 100, 60), /已经是这个尺寸/)
  const out = resizeImage(icon(), 50, 120)
  assert.deepEqual([out.width, out.height], [50, 120])
})

test('trimImage：按透明度找内容外框裁掉四周，留边补透明', () => {
  const out = trimImage(icon(), 8, 0)
  assert.deepEqual([out.width, out.height], [30, 20])
  assert.deepEqual(px(out, 0, 0), [220, 30, 30, 255])
  const pad = trimImage(icon(), 8, 4)
  assert.deepEqual([pad.width, pad.height], [38, 28])
  assert.equal(px(pad, 0, 0)[3], 0)
  assert.deepEqual(px(pad, 4, 4), [220, 30, 30, 255])
  // 很淡的阴影：阈值以下的算透明，一起裁掉
  const shadow = icon()
  paste(shadow, blank(5, 5, [0, 0, 0, 6]), 0, 0)
  assert.deepEqual([trimImage(shadow, 8, 0).width, trimImage(shadow, 0, 0).width], [30, 50])
})

test('trimImage：没有透明边、整张透明时报清楚原因', () => {
  assert.throws(() => trimImage(blank(10, 10, [1, 2, 3, 255]), 8, 0), /没有多余的透明边/)
  assert.throws(() => trimImage(blank(10, 10), 8, 0), /整张图都是透明的/)
})

test('processImageFile：不是 PNG 时提示先换成 PNG', () => {
  assert.throws(() => processImageFile(Buffer.from('not a png'), { kind: 'upscale', scale: 2 }), /只能处理 PNG/)
})

test('displaySizeAfter：缩放用目标尺寸，裁边按比例缩，高清化不变', () => {
  const display = { width: 50, height: 30 }
  const from = { width: 100, height: 60 }
  assert.deepEqual(
    displaySizeAfter({ kind: 'resize', width: 64, height: 64 }, display, from, { width: 64, height: 64 }),
    {
      width: 64,
      height: 64,
    },
  )
  assert.deepEqual(displaySizeAfter({ kind: 'upscale', scale: 2 }, display, from, { width: 200, height: 120 }), display)
  assert.deepEqual(
    displaySizeAfter({ kind: 'trim', threshold: 8, padding: 0 }, display, from, { width: 30, height: 20 }),
    { width: 15, height: 10 },
  )
})

test('ImageProcessInput：校验参数，裁边的阈值和留边有默认值', () => {
  const p = ImageProcessInput.parse({ op: { kind: 'trim' } })
  assert.deepEqual(p.op, { kind: 'trim', threshold: 8, padding: 0 })
  assert.equal(ImageProcessInput.safeParse({ op: { kind: 'upscale', scale: 8 } }).success, false)
  assert.equal(ImageProcessInput.safeParse({ op: { kind: 'resize', width: 0, height: 10 } }).success, false)
  assert.equal(ImageProcessInput.safeParse({ op: { kind: 'blur' } }).success, false)
})

test('processDesignImage：结果存成新的一版并选中，旧版留着；正在生成时拒绝', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'ud-image-tools-'))
  try {
    await writeFile(path.join(dir, 'a.png'), encodePng(icon()))
    const img = DesignImage.parse({
      id: 'img_1',
      name: 'Icon',
      width: 100,
      height: 60,
      variants: [{ file: 'a.png', source: 'cli', width: 100, height: 60, at: 'x' }],
    })
    const d = { id: 'd1', images: [img] } as unknown as Design
    let n = 0
    const deps = {
      dir,
      now: () => 'now',
      store: async (_: Design, buf: Buffer) => {
        const file = `out${++n}.png`
        await writeFile(path.join(dir, file), buf)
        const out = decodePng(buf)!
        return { file, width: out.width, height: out.height }
      },
    }
    assert.equal(
      await processDesignImage(d, 'img_1', ImageProcessInput.parse({ op: { kind: 'trim' } }), deps),
      undefined,
    )
    assert.equal(img.variants.length, 2)
    assert.equal(img.selected, 1)
    assert.deepEqual(img.variants[1], { file: 'out1.png', source: 'edit', width: 30, height: 20, at: 'now' })
    assert.deepEqual([img.width, img.height], [30, 20])
    // 指定从第一版（原图）处理
    await processDesignImage(d, 'img_1', { variant: 0, op: { kind: 'upscale', scale: 2 } }, deps)
    assert.deepEqual([img.variants[2].width, img.variants[2].height, img.selected], [200, 120, 2])
    assert.equal((await processDesignImage(d, 'nope', { op: { kind: 'upscale', scale: 2 } }, deps))?.status, 404)
    img.status = 'generating'
    assert.equal((await processDesignImage(d, 'img_1', { op: { kind: 'upscale', scale: 2 } }, deps))?.status, 409)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
