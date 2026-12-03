import assert from 'node:assert/strict'
import test from 'node:test'
import { blank, paste, type Img } from '../raster.ts'
import { keySheet, sheetBlocks } from './blocks.ts'
import { restoreFromParts } from './build.ts'
import { cutFromSheet, unionBox } from './cut.ts'
import { placeContext, placePart } from './place.ts'
import { PartsManifest } from './schema.ts'
import { backgroundSheetPrompt, plannedSheetPrompt } from './prompt.ts'

type C = [number, number, number, number]
function frame(img: Img, x: number, y: number, w: number, h: number, edge: C, fill: C) {
  paste(img, blank(w, h, edge), x, y)
  paste(img, blank(w - 4, h - 4, fill), x + 2, y + 2)
}
const GOLD: C = [200, 160, 60, 255]
const PANEL: C = [40, 30, 60, 255]
const SLOT_EDGE: C = [120, 100, 170, 255]
const SLOT: C = [16, 10, 26, 255]
const GREEN: C = [0, 255, 0, 255]

/** 原画：面板里一排三个空格子，面板下面一个按钮 */
function screen(): Img {
  const img = blank(400, 260, [18, 12, 30, 255])
  frame(img, 40, 30, 320, 160, GOLD, PANEL)
  for (const x of [70, 170, 270]) frame(img, x, 70, 60, 60, SLOT_EDGE, SLOT)
  frame(img, 140, 205, 120, 40, GOLD, [110, 50, 40, 255])
  return img
}

/** 中件拆解图：绿底，第一行格子的常态、选中态，第二行按钮；比原画画得大 */
function sheet(): Img {
  const img = blank(500, 300, GREEN)
  frame(img, 30, 30, 90, 90, SLOT_EDGE, SLOT)
  frame(img, 160, 30, 90, 90, [240, 220, 120, 255], SLOT)
  frame(img, 30, 180, 180, 60, GOLD, [110, 50, 40, 255])
  return img
}

test('切块建议：去绿底后按连通块切开，按行、行里从左到右编号', () => {
  const blocks = sheetBlocks(keySheet(sheet()))
  assert.equal(blocks.length, 3)
  assert.deepEqual(
    blocks.map((b) => [b.n, b.x, b.y]),
    [
      [1, 30, 30],
      [2, 160, 30],
      [3, 30, 180],
    ],
  )
})

test('切件：按块切下、收紧到不透明的范围，绿底变透明；几块的并集是一个框', () => {
  const keyed = keySheet(sheet())
  const img = cutFromSheet(keyed, { x: 20, y: 20, w: 110, h: 110 })!
  assert.equal(img.width, 90)
  assert.equal(img.height, 90)
  assert.equal(img.data[3], 255, '格子的边是不透明的')
  assert.equal(cutFromSheet(keyed, { x: 300, y: 150, w: 50, h: 50 }), undefined, '空的地方切不出东西')
  assert.deepEqual(
    unionBox([
      { x: 0, y: 0, w: 10, h: 10 },
      { x: 20, y: 5, w: 10, h: 10 },
    ]),
    { x: 0, y: 0, w: 30, h: 15 },
  )
})

test('对位：拆解图里画大了的格子也能找回原画里的位置，三个格子一个是本体、两个是重复的位置', () => {
  const art = screen()
  const ctx = placeContext(art)
  const keyed = keySheet(sheet())
  const slot = cutFromSheet(keyed, { x: 30, y: 30, w: 90, h: 90 })!
  const r = placePart(ctx, slot, { container: true })
  assert.ok(r.box, '找到了位置')
  assert.ok(r.score >= 0.6, `分数 ${r.score}`)
  assert.equal(r.instances.length, 2)
  assert.ok(Math.abs(r.box!.y - 70) <= 3)
  const button = cutFromSheet(keyed, { x: 30, y: 180, w: 180, h: 60 })!
  const b = placePart(ctx, button, { container: true })
  assert.ok(b.box && Math.abs(b.box.x - 140) <= 3 && Math.abs(b.box.y - 205) <= 3, JSON.stringify(b))
})

test('件表变成还原的元素表：重复的位置展开成元素、各态当图层、没有背景件时补整屏背景', () => {
  const m = PartsManifest.parse({
    concept: 'c1_1',
    art: { width: 400, height: 260 },
    designSize: { X: 1920, Y: 1080 },
    elements: [
      {
        id: 'slot',
        name: 'Slot_Item',
        kind: 'slot',
        states: { normal: 'a.png', selected: 'b.png' },
        box: { x: 70, y: 70, w: 60, h: 60 },
        instances: [
          { x: 170, y: 70 },
          { x: 270, y: 70 },
        ],
      },
      {
        id: 'use',
        name: 'Btn_Use',
        kind: 'tab',
        states: { normal: 'c.png', hover: 'd.png' },
        box: { x: 140, y: 205, w: 120, h: 40 },
      },
      { id: 'title', kind: 'text', box: { x: 50, y: 35, w: 80, h: 20 }, text: { content: '背包' } },
      { id: 'lost', kind: 'icon', states: { normal: 'e.png' } },
    ],
  })
  const r = restoreFromParts(m, 'art.png')
  const ids = r.elements.map((e) => e.id)
  assert.deepEqual(ids, ['bg_main', 'slot', 'slot__2', 'slot__3', 'use', 'title'], '没对位的件跳过')
  assert.equal(r.elements.find((e) => e.id === 'slot__3')?.layer, 'a.png')
  assert.equal(r.elements.find((e) => e.id === 'use')?.kind, 'button', '页签按按钮编')
  assert.equal(r.elements.find((e) => e.id === 'use')?.states?.hover, 'd.png')
  assert.equal(r.groups.length, 1, '三个一样的格子排成一组')
  assert.equal(r.source?.kind, 'concept')
})

test('零部件图需求单照清单写：只画列出的几件、透明底（退回纯绿底）、不带编号文字、容器画空、各态一行；背景图带描述', () => {
  const p = plannedSheetPrompt(
    {
      title: 'buttons',
      parts: [
        { name: '主按钮', look: 'gold pill button; states: normal / hover / pressed / disabled' },
        { name: '页签', look: '' },
      ],
    },
    {},
  )
  assert.match(p, /EXACTLY these 2 parts \(buttons\)/)
  assert.match(p, /1\. 主按钮 — gold pill button/)
  assert.match(p, /2\. 页签\n|2\. 页签$/m)
  assert.match(p, /TRANSPARENT background/)
  assert.match(p, /#00FF00/)
  assert.match(p, /NO numbers, labels/)
  assert.match(p, /EMPTY/)
  assert.match(p, /normal, hover, pressed, disabled/)
  const bg = backgroundSheetPrompt({ look: 'blurred castle hall' })
  assert.match(bg, /ONLY its full-screen BACKGROUND/)
  assert.match(bg, /blurred castle hall/)
  assert.match(bg, /Remove every UI element/)
})

test('拆解图去底：真透明不动，GPT 画成假透明的棋盘格也能去掉', () => {
  // 白 / 浅灰的棋盘格（ChatGPT 做不出透明时常这样画），中间一块深色的件
  const img = blank(200, 120, [255, 255, 255, 255])
  for (let y = 0; y < 120; y += 10)
    for (let x = 0; x < 200; x += 10) if ((x + y) % 20 === 0) paste(img, blank(10, 10, [204, 204, 204, 255]), x, y)
  paste(img, blank(60, 40, [60, 30, 80, 255]), 70, 40)
  const keyed = keySheet(img)
  assert.equal(keyed.data[3], 0)
  assert.equal(keyed.data[(60 * 200 + 100) * 4 + 3], 255)
  const blocks = sheetBlocks(keyed)
  assert.equal(blocks.length, 1)
  // 本来就透明的原样交回
  const clear = blank(50, 50, [0, 0, 0, 0])
  paste(clear, blank(10, 10, [200, 0, 0, 255]), 20, 20)
  assert.equal(keySheet(clear), clear)
})
