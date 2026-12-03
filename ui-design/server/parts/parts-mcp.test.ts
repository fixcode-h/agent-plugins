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

function setup(stage: 'plan' | 'white' | 'images', manifest?: PartsManifest) {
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
          id: 'sheet-parts-1',
          category: 'parts',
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

test('列清单轮：parts_sheets 收 plan 记在会话上，格式不对说清楚；不能搭控件、不能出图', async () => {
  const { call, close, parts } = setup('plan')
  const bad = await call('parts_sheets', { plan: { sheets: [{ title: 'x', parts: [] }] } })
  assert.ok(bad.error)
  assert.match(bad.text, /清单格式不对/)
  const tree = await call('add_widgets', { items: [{ parent: 'RootCanvas', widget: { Type: 'Image', Name: 'A' } }] })
  assert.ok(tree.error)
  assert.match(tree.text, /列部件清单这一轮/)
  const plan = {
    sheets: [
      { title: '按钮', parts: [{ name: '主按钮', look: 'gold button; states: normal / hover' }] },
      {
        title: '格子',
        parts: [
          { name: '格子底框', look: 'dark slot' },
          { name: '选中框', look: 'glow' },
        ],
      },
    ],
    background: 'blurred castle hall',
  }
  const ok = await call('parts_sheets', { plan })
  assert.ok(!ok.error, ok.text)
  assert.match(ok.text, /2 张零部件图、3 件/)
  assert.equal(parts.plan?.sheets.length, 2)
  assert.equal(parts.changed, true)
  close()
})

test('白模轮：照常给搭界面的工具和 parts_sheets，不能出图；旧的拆件工具说清楚改用什么', async () => {
  const { call, names, close } = setup('white')
  const list = await names()
  assert.ok(list.includes('parts_sheets'))
  assert.ok(list.includes('add_widgets'))
  assert.ok(!list.includes('crop_parts'))
  const sheets = await call('parts_sheets')
  assert.ok(!sheets.error)
  assert.match(sheets.text, /sheet-parts-1/)
  assert.match(sheets.text, /"blocks":\[\[1,/)
  const ok = await call('add_widgets', {
    items: [{ parent: 'RootCanvas', widget: { Type: 'Image', Name: 'Slot_Item' } }],
  })
  assert.ok(!ok.error, '白模轮能搭控件')
  const img = await call('add_images', {
    images: [
      {
        id: 'slot',
        name: 'Slot',
        prompt: 'slot',
        width: 64,
        height: 64,
        part: { sheet: 'sheet-parts-1', blocks: [1] },
      },
    ],
  })
  assert.ok(img.error)
  assert.match(img.text, /白模这一轮/)
  for (const old of ['crop_parts', 'place_parts', 'build_from_parts']) {
    const r = await call(old, {})
    assert.ok(r.error)
    assert.match(r.text, /已经去掉了/)
  }
  const layout = await call('propose_layout', { regions: [] })
  assert.ok(layout.error)
  assert.match(layout.text, /部件图 → 白模 → 生图/)
  close()
})

test('生图轮：add_images 的 part 要指向真有的部件图和块，写对了照常记下', async () => {
  const { call, session, close } = setup('images')
  const bad = await call('add_images', {
    images: [{ id: 'slot', name: 'Slot', prompt: 'slot', width: 64, height: 64, part: { sheet: 'nope', blocks: [1] } }],
  })
  assert.ok(bad.error)
  assert.match(bad.text, /没有部件图 nope/)
  const noBlock = await call('add_images', {
    images: [
      {
        id: 'slot',
        name: 'Slot',
        prompt: 'slot',
        width: 64,
        height: 64,
        part: { sheet: 'sheet-parts-1', blocks: [99] },
      },
    ],
  })
  assert.ok(noBlock.error)
  assert.match(noBlock.text, /没有块 99/)
  const ok = await call('add_images', {
    images: [
      {
        id: 'slot',
        name: 'Slot',
        prompt: 'slot',
        width: 64,
        height: 64,
        part: { sheet: 'sheet-parts-1', blocks: [1] },
      },
    ],
  })
  assert.ok(!ok.error, ok.text)
  assert.deepEqual(session.images[0].part, { sheet: 'sheet-parts-1', blocks: [1] })
  assert.equal(session.images[0].transparent, true, '默认透明底')
  close()
})
