import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { blank, paste, type Img } from '../../shared/raster.ts'
import { emptyRoot, type Design } from '../../shared/design.ts'
import { keySheet, sheetBlocks } from '../../shared/parts/blocks.ts'
import { PartsManifest } from '../../shared/parts/schema.ts'
import { DEFAULT_THRESHOLDS } from '../../shared/restore/thresholds.ts'
import { walk } from '../../shared/umg.ts'
import { decodePng, encodePng } from '../image.ts'
import { designMcpApi, openDesignSession } from '../design-mcp.ts'
import type { PartsSession } from './tools.ts'

type C = [number, number, number, number]
function frame(img: Img, x: number, y: number, w: number, h: number, edge: C, fill: C) {
  paste(img, blank(w, h, edge), x, y)
  paste(img, blank(w - 4, h - 4, fill), x + 2, y + 2)
}
const GOLD: C = [200, 160, 60, 255]
const PANEL: C = [40, 30, 60, 255]
const SLOT_EDGE: C = [120, 100, 170, 255]
const SLOT: C = [16, 10, 26, 255]

/** 原画：面板里一排三个空格子，下面一个按钮 */
function screen(): Img {
  const img = blank(400, 260, [18, 12, 30, 255])
  frame(img, 40, 30, 320, 160, GOLD, PANEL)
  for (const x of [70, 170, 270]) frame(img, x, 70, 60, 60, SLOT_EDGE, SLOT)
  frame(img, 140, 205, 120, 40, GOLD, [110, 50, 40, 255])
  return img
}

/** 中件拆解图（绿底）：格子、按钮，画得比原画大 */
function sheet(): Img {
  const img = blank(500, 300, [0, 255, 0, 255])
  frame(img, 30, 30, 90, 90, SLOT_EDGE, SLOT)
  frame(img, 30, 180, 180, 60, GOLD, [110, 50, 40, 255])
  return img
}

function setup(stage: 'cut' | 'build', manifest?: PartsManifest) {
  const dir = mkdtempSync(path.join(tmpdir(), 'parts-mcp-'))
  const write = (name: string, img: Img) => {
    writeFileSync(path.join(dir, name), encodePng(img))
    return name
  }
  const art = write('art.png', screen())
  const sh = sheet()
  write('sheet.png', sh)
  let n = 0
  const m =
    manifest ??
    PartsManifest.parse({
      concept: 'c1_1',
      art: { width: 400, height: 260 },
      designSize: { X: 1920, Y: 1080 },
      sheets: [
        {
          id: 'sheet-medium',
          category: 'medium',
          file: 'sheet.png',
          width: 500,
          height: 300,
          blocks: sheetBlocks(keySheet(sh)),
        },
      ],
    })
  const parts: PartsSession = {
    stage,
    manifest: m,
    conceptPath: path.join(dir, art),
    read: async (file) => decodePng(readFileSync(path.join(dir, path.basename(file))))!,
    store: async (img) => ({ file: write(`p${++n}.png`, img), width: img.width, height: img.height }),
    dir,
    thresholds: DEFAULT_THRESHOLDS,
    now: () => '2026-12-03T00:00:00Z',
    changed: false,
    cache: { keyed: new Map() },
  }
  const d: Design = {
    id: 'd1',
    projectId: 'p1',
    kind: 'game',
    title: 'T',
    designSize: { X: 1920, Y: 1080 },
    style: '',
    root: emptyRoot('game'),
    components: [],
    images: [],
    annotations: [],
    messages: [],
    rev: 0,
    createdAt: '',
    updatedAt: '',
  } as unknown as Design
  const s = openDesignSession(
    d,
    () => {},
    { dir, attachments: [], imagePath: () => undefined, conceptPath: () => path.join(dir, art) },
    { parts },
  )
  const app = designMcpApi()
  let id = 0
  const post = async (method: string, params: unknown) =>
    (await (
      await app.request(`/design/${s.token}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }),
      })
    ).json()) as any
  const call = async (name: string, args: unknown = {}) => {
    const j = await post('tools/call', { name, arguments: args })
    return { text: j.result.content[0].text as string, error: !!j.result.isError }
  }
  const names = async () => ((await post('tools/list', {})).result.tools as { name: string }[]).map((x) => x.name)
  return { call, names, parts, session: s.session, close: s.close }
}

test('拆件轮：只给切件、对位、看图、提问的工具，搭界面和旧的 propose_layout 都说清楚改用什么', async () => {
  const { call, names, close } = setup('cut')
  assert.deepEqual((await names()).sort(), [
    'ask_user',
    'crop_parts',
    'inspect_image',
    'parts_sheets',
    'place_parts',
    'view_image',
  ])
  const blocked = await call('add_widgets', { items: [{ parent: 'RootCanvas', widget: { Type: 'Image', Name: 'X' } }] })
  assert.ok(blocked.error)
  assert.match(blocked.text, /拆件这一轮/)
  const old = await call('propose_layout', { regions: [] })
  assert.ok(old.error)
  assert.match(old.text, /改成拆件/)
  const early = await call('build_from_parts')
  assert.ok(early.error, '确认前不能拼界面')
  close()
})

test('切件 → 对位 → 确认后拼界面：按块编号切、从原画抠、文字项，对上位置，编出控件树和切图', async () => {
  const cut = setup('cut')
  const sheets = await cut.call('parts_sheets')
  assert.match(sheets.text, /"blocks":\[\[1,30,30,90,90\],\[2,30,180,180,60\]\]/)
  const crop = await cut.call('crop_parts', {
    items: [
      { id: 'slot', name: 'Slot_Item', kind: 'slot', sheet: 'sheet-medium', blocks: [1], nineSlice: true },
      { id: 'use', name: 'Btn_Use', kind: 'button', sheet: 'sheet-medium', blocks: [2] },
      { id: 'bag', name: 'Panel_Bag', kind: 'panel', from: 'concept', box: { x: 40, y: 30, w: 320, h: 160 } },
      { id: 'title', name: 'Txt_Title', kind: 'text', box: { x: 50, y: 34, w: 80, h: 20 }, text: { content: '背包' } },
      { id: 'bad', kind: 'slot', sheet: 'sheet-medium', blocks: [9] },
    ],
  })
  assert.ok(!crop.error, crop.text)
  assert.match(crop.text, /切好 4 件/)
  assert.match(crop.text, /bad：sheet-medium 里没有块 9/)
  assert.match(crop.text, /总览图/)
  const placed = await cut.call('place_parts')
  assert.ok(!placed.error, placed.text)
  const m = cut.parts.manifest
  const slot = m.elements.find((e) => e.id === 'slot')!
  assert.ok(slot.box && Math.abs(slot.box.y - 70) <= 3, JSON.stringify(slot))
  assert.equal(slot.instances.length, 2, '三个格子：一个本体两个重复')
  assert.equal(m.elements.find((e) => e.id === 'bag')?.score, 1, '从原画抠的位置就是抠的那块')
  assert.equal(m.sheets[0].blocks[0].part, 'slot', '块记上被切进了哪一件')
  assert.ok(cut.parts.changed)
  cut.close()

  // 用户确认后的下一轮：按件拼界面
  const build = setup('build', PartsManifest.parse({ ...structuredClone(m), status: 'confirmed' }))
  assert.ok((await build.names()).includes('build_from_parts'))
  assert.ok(!(await build.names()).includes('crop_parts'))
  // 件的 PNG 在上一轮的目录里：读的时候按文件名去那里找
  build.parts.read = cut.parts.read
  const r = await build.call('build_from_parts')
  assert.ok(!r.error, r.text)
  const out = JSON.parse(r.text)
  assert.ok(out.widgets >= 6, r.text)
  assert.equal(build.parts.manifest.status, 'built')
  const names: string[] = []
  walk(build.session.state.root, (w) => names.push(w.Name))
  assert.ok(names.includes('Btn_Use'), names.join(','))
  assert.ok(names.includes('Txt_Title'), names.join(','))
  assert.ok(
    build.session.design.images.some((i) => i.nineSlice),
    '标了九宫格的格子量了边距',
  )
  build.close()
})
