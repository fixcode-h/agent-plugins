import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { Img } from '../image.ts'
import { decodePng, encodePng } from '../image.ts'
import type { Design } from '../../shared/design.ts'
import { walk } from '../../shared/umg.ts'
import { drawBlocks, keySheet } from '../../shared/parts/blocks.ts'
import { nineSliceIds, restoreFromParts } from '../../shared/parts/build.ts'
import { contactSheet, cutFromConcept, cutFromSheet, unionBox } from '../../shared/parts/cut.ts'
import { placeContext, placePart, type PlaceCtx } from '../../shared/parts/place.ts'
import {
  PART_KINDS,
  PART_STATES,
  PARTS_MIN_SCORE,
  PartText,
  type PartKind,
  type PartState,
  type PartsElement,
  type PartsManifest,
} from '../../shared/parts/schema.ts'
import { detectNineSlice } from '../../shared/restore/assets.ts'
import type { Box } from '../../shared/restore/schema.ts'
import { runStep } from '../../shared/restore/steps.ts'
import type { RestoreThresholds } from '../../shared/restore/thresholds.ts'

/**
 * 拆件的四个设计工具（设计稿第 5.2 节）：parts_sheets 看拆解图和切块建议、crop_parts 批量切件、
 * place_parts 贴回原画对位、build_from_parts 按件表拼控件树。裁切、去底、对位、编译都在面板本机算，AI 只做判断，
 * 一轮下来十来次调用，替代以前从零手搭的几十次 add_widgets。
 * 前三个只在「拆件」这一轮给，build_from_parts 只在用户确认件以后的「拼界面」这一轮给（design-mcp.ts 按阶段挑工具）
 */

export interface PartsSession {
  stage: 'cut' | 'build'
  /** 这一轮的件表（改在这份上，这一轮结束后存进设计） */
  manifest: PartsManifest
  /** 模板原画的本机路径 */
  conceptPath: string
  /** 读设计图片目录里的文件 */
  read: (file: string) => Promise<Img>
  /** 存一张图到设计的图片目录 */
  store: (img: Img) => Promise<{ file: string; width: number; height: number }>
  /** 放给 AI 看的预览图（这一轮的工作目录） */
  dir: string
  thresholds: RestoreThresholds
  now: () => string
  changed: boolean
  cache: { art?: Img; place?: PlaceCtx; keyed: Map<string, Img> }
}

/** 拼界面的结果：控件树、图片、数据集交回设计对话的会话（design-mcp.ts 接着照常改、存） */
export interface BuildOutput {
  root: Design['root']
  components: Design['components']
  images: Design['images']
  data: Design['data']
}

type Result = { text: string; isError?: boolean }
const err = (text: string): Result => ({ text, isError: true })
const str = (v: unknown) => (typeof v === 'string' ? v : '')
const num = (v: unknown) => (typeof v === 'string' ? parseFloat(v) : Number(v))
const boxOf = (v: any): Box | undefined => {
  const b = { x: num(v?.x), y: num(v?.y), w: num(v?.w), h: num(v?.h) }
  return [b.x, b.y, b.w, b.h].every(Number.isFinite) && b.w >= 2 && b.h >= 2 ? b : undefined
}

export const PARTS_TOOLS = [
  {
    name: 'parts_sheets',
    description:
      '列出这次的拆解图（GPT 按类别出的：large 大件、medium 中件（同一控件各态一行，从左到右常态、悬停、按下、禁用 / 选中）、icon 图标），每张给一张画好切块建议的预览图（文件，用读图的能力看）和块的列表（编号 n 和拆解图像素坐标）。',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'crop_parts',
    description:
      '批量切件（每次最多 40 件），面板去底（透明底不动，绿底、假透明的棋盘格抠掉）、收边、存成透明 PNG，返回每件的尺寸和一张所有件的总览图。' +
      '每件：id（snake_case，同一控件各态共用 id）、name（英文 PascalCase 加类型前缀，之后就是控件名）、kind、state（默认 normal）、nineSlice（能九宫格拉伸的框写 true）、note；' +
      '来源三选一：sheet + blocks（块编号，几块合成一件）、sheet + box（拆解图像素，建议不对时自己画）、from "concept" + box（原画像素，从原画抠：拆解图里没有或画得不像的件）。' +
      'kind 写 "text" 的是文字项：不切图，写 box（原画像素）和 text {content, px 字高, color, align, bold}。remove 写要删掉的件 id。同一个 id + state 再切一次会替换。',
    inputSchema: {
      type: 'object',
      properties: {
        items: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              name: { type: 'string' },
              kind: { type: 'string', enum: [...PART_KINDS, 'text'] },
              state: { type: 'string', enum: [...PART_STATES] },
              nineSlice: { type: 'boolean' },
              sheet: { type: 'string' },
              blocks: { type: 'array', items: { type: 'number' } },
              box: {
                type: 'object',
                properties: {
                  x: { type: 'number' },
                  y: { type: 'number' },
                  w: { type: 'number' },
                  h: { type: 'number' },
                },
              },
              from: { type: 'string', enum: ['sheet', 'concept'] },
              text: { type: 'object' },
              note: { type: 'string' },
            },
            required: ['id', 'kind'],
          },
        },
        remove: { type: 'array', items: { type: 'string' } },
      },
    },
  },
  {
    name: 'place_parts',
    description:
      '把切下的件贴回原画找位置：返回每件在原画里的框（原画像素）和对位分数（0~1，低于 0.6 要看一眼），重复的件（格子、页签）返回全部位置和间距。' +
      'ids 不写就是所有还没对位的件；near 写大概在哪一块（原画像素），只在那块里找。从原画抠的件和文字项位置已经定了，不用对位。',
    inputSchema: {
      type: 'object',
      properties: {
        ids: { type: 'array', items: { type: 'string' } },
        near: {
          type: 'object',
          properties: { x: { type: 'number' }, y: { type: 'number' }, w: { type: 'number' }, h: { type: 'number' } },
        },
        all: { type: 'boolean', description: '已经对过位的也重新找' },
      },
    },
  },
  {
    name: 'build_from_parts',
    description:
      '按用户确认的件表一次拼好控件树：容器 + 九宫格底图、按钮各态、文字、重复的抽成子控件 + 网格 + 假数据，位置全部来自对位结果。' +
      '返回控件数、校验分和跑位的元素；之后用 update_widgets / rename_widgets 改几处、补语义。会替换掉上一次按件拼出来的部分。',
    inputSchema: { type: 'object', properties: {} },
  },
] as const

export const PARTS_TOOL_NAMES = new Set<string>(PARTS_TOOLS.map((x) => x.name))

async function artOf(p: PartsSession) {
  if (p.cache.art) return p.cache.art
  const img = decodePng(await readFile(p.conceptPath))
  if (!img) throw new Error('模板原画不是 PNG，读不出来')
  p.cache.art = img
  return img
}

async function keyedOf(p: PartsSession, sheetId: string) {
  const hit = p.cache.keyed.get(sheetId)
  if (hit) return hit
  const sh = p.manifest.sheets.find((s) => s.id === sheetId)
  if (!sh || !sh.file) throw new Error(`没有拆解图 ${sheetId}`)
  const img = keySheet(await p.read(sh.file))
  p.cache.keyed.set(sheetId, img)
  return img
}

async function preview(p: PartsSession, name: string, img: Img) {
  await mkdir(p.dir, { recursive: true })
  const file = path.join(p.dir, `${name}.png`)
  await writeFile(file, encodePng(img))
  return file
}

async function sheetsTool(p: PartsSession): Promise<Result> {
  const m = p.manifest
  if (!m.sheets.length)
    return { text: '这次没有拆解图（图片来源出不了），所有件都用 crop_parts 的 from "concept" + box 从原画抠。' }
  const out = []
  for (const s of m.sheets) {
    if (s.error || !s.file) {
      out.push({ id: s.id, category: s.category, error: `没出来：${s.error ?? ''}，这一类从原画抠` })
      continue
    }
    const file = await preview(p, `blocks-${s.id}`, drawBlocks(await p.read(s.file), s.blocks))
    out.push({
      id: s.id,
      category: s.category,
      size: `${s.width}x${s.height}`,
      preview: file,
      blocks: s.blocks.map((b) => [b.n, Math.round(b.x), Math.round(b.y), Math.round(b.w), Math.round(b.h)]),
    })
  }
  return {
    text: `${JSON.stringify({ sheets: out })}\nblocks 每项是 [编号, x, y, w, h]（拆解图像素）。用读图的能力看 preview 判断每块是什么，再用 crop_parts 切。`,
  }
}

/** 一条切件请求 → 这一件这一态的图（文字项没有图） */
async function cutOne(p: PartsSession, it: any): Promise<{ img?: Img; src: Partial<PartsElement>; error?: string }> {
  if (str(it.kind) === 'text') {
    const box = boxOf(it.box)
    if (!box) return { src: {}, error: '文字项要写 box（原画像素）' }
    const tx = PartText.safeParse(it.text ?? {})
    if (!tx.success || !tx.data.content.trim()) return { src: {}, error: '文字项要写 text.content' }
    return { src: { from: 'concept', box, score: 1, text: tx.data } }
  }
  if (str(it.from) === 'concept') {
    const box = boxOf(it.box)
    if (!box) return { src: {}, error: 'from "concept" 要写 box（原画像素，宽高至少 2）' }
    const art = await artOf(p)
    const b = {
      x: Math.max(0, Math.round(box.x)),
      y: Math.max(0, Math.round(box.y)),
      w: Math.round(box.w),
      h: Math.round(box.h),
    }
    b.w = Math.min(b.w, art.width - b.x)
    b.h = Math.min(b.h, art.height - b.y)
    if (b.w < 2 || b.h < 2) return { src: {}, error: 'box 在原画外面' }
    return { img: cutFromConcept(art, b), src: { from: 'concept', box: b, score: 1, cut: b } }
  }
  const sheetId = str(it.sheet)
  const sh = p.manifest.sheets.find((s) => s.id === sheetId)
  if (!sh || !sh.file) return { src: {}, error: `没有拆解图 ${sheetId || '（没写 sheet）'}` }
  let region = boxOf(it.box)
  const nums = Array.isArray(it.blocks) ? it.blocks.map(num).filter(Number.isFinite) : []
  if (!region && nums.length) {
    const picked = sh.blocks.filter((b) => nums.includes(b.n))
    if (picked.length !== nums.length) return { src: {}, error: `${sheetId} 里没有块 ${nums.join('、')}` }
    region = unionBox(picked)
  }
  if (!region) return { src: {}, error: '要写 blocks（块编号）或 box（拆解图像素）' }
  const img = cutFromSheet(await keyedOf(p, sheetId), region)
  if (!img) return { src: {}, error: '这块去掉底以后是空的' }
  for (const b of sh.blocks) if (nums.includes(b.n)) b.part = str(it.id)
  return { img, src: { from: 'sheet', sheet: sheetId, blocks: nums.length ? nums : undefined, cut: region } }
}

async function cropTool(p: PartsSession, a: any): Promise<Result> {
  const m = p.manifest
  const items: any[] = Array.isArray(a.items) ? a.items : []
  const remove: string[] = Array.isArray(a.remove) ? a.remove.map(str).filter(Boolean) : []
  if (!items.length && !remove.length) return err('items 写要切的件，remove 写要删掉的件 id')
  if (items.length > 40) return err(`一次最多 40 件，这次 ${items.length} 件，分几次切`)
  if (remove.length) {
    m.elements = m.elements.filter((e) => !remove.includes(e.id))
    p.changed = true
  }
  const problems: string[] = []
  const shown: { label: string; img: Img }[] = []
  const done: string[] = []
  for (const [i, it] of items.entries()) {
    const id = str(it.id).trim()
    const kind = str(it.kind) as PartKind | 'text'
    const state = (str(it.state) || 'normal') as PartState
    if (!/^[A-Za-z0-9_-]+$/.test(id)) {
      problems.push(`第 ${i + 1} 件的 id 只能用字母、数字、下划线`)
      continue
    }
    if (![...PART_KINDS, 'text'].includes(kind)) {
      problems.push(`${id} 的 kind 要是 ${[...PART_KINDS, 'text'].join(' / ')}`)
      continue
    }
    if (!PART_STATES.includes(state)) {
      problems.push(`${id} 的 state 要是 ${PART_STATES.join(' / ')}`)
      continue
    }
    const r = await cutOne(p, it)
    if (r.error) {
      problems.push(`${id}：${r.error}`)
      continue
    }
    const stored = r.img ? await p.store(r.img) : undefined
    const prev = m.elements.find((e) => e.id === id)
    const name = str(it.name).trim() || prev?.name || id
    // 换了常态的来源（或位置定了的从原画抠）位置要重新算；只加别的态不动位置
    const resetPlace = state === 'normal' && r.src.from !== 'concept'
    const next: PartsElement = {
      ...(prev ?? { id, states: {}, instances: [], from: 'sheet' }),
      name,
      kind,
      ...(typeof it.nineSlice === 'boolean' ? { nineSlice: it.nineSlice } : {}),
      ...(str(it.note) ? { note: str(it.note).slice(0, 400) } : {}),
      states: { ...(prev?.states ?? {}), ...(stored ? { [state]: stored.file } : {}) },
      ...(state === 'normal'
        ? {
            from: r.src.from ?? 'sheet',
            sheet: r.src.sheet,
            blocks: r.src.blocks,
            cut: r.src.cut,
            text: r.src.text,
            box: resetPlace ? undefined : r.src.box,
            score: resetPlace ? undefined : r.src.score,
            instances: resetPlace ? [] : (prev?.instances ?? []),
          }
        : {}),
    } as PartsElement
    m.elements = prev ? m.elements.map((e) => (e.id === id ? next : e)) : [...m.elements, next]
    p.changed = true
    done.push(`${id}${state === 'normal' ? '' : `@${state}`}${r.img ? ` ${r.img.width}x${r.img.height}` : ''}`)
    if (r.img) shown.push({ label: `${id}@${state}`, img: r.img })
  }
  if (m.elements.length > 300) return err('件太多了（最多 300 件），重复的只切一次')
  const overview = shown.length ? await preview(p, `parts-${Date.now()}`, contactSheet(shown.map((x) => x.img))) : ''
  return {
    text: [
      done.length ? `切好 ${done.length} 件：${done.join('、')}` : '',
      overview ? `总览图（编号是上面的顺序，用读图的能力看一眼有没有切坏、带绿边）：${overview}` : '',
      problems.length ? `没切的：\n${problems.join('\n')}` : '',
      done.length ? '切完全部后调 place_parts 对位。' : '',
    ]
      .filter(Boolean)
      .join('\n'),
    isError: !done.length && !remove.length,
  }
}

const CONTAINER: PartKind[] = ['background', 'panel', 'frame', 'button', 'tab', 'slot', 'bar']

async function placeTool(p: PartsSession, a: any): Promise<Result> {
  const m = p.manifest
  const ids: string[] = Array.isArray(a.ids) ? a.ids.map(str) : []
  const near = boxOf(a.near)
  const list = m.elements.filter(
    (e) =>
      e.kind !== 'text' &&
      e.from !== 'concept' &&
      e.states.normal &&
      (ids.length ? ids.includes(e.id) : a.all || !e.box),
  )
  if (!list.length) return { text: '没有要对位的件（从原画抠的、文字项位置已经定了）' }
  const art = await artOf(p)
  p.cache.place ??= placeContext(art)
  const rows: unknown[] = []
  const low: string[] = []
  for (const e of list) {
    if (e.kind === 'background') {
      Object.assign(e, { box: { x: 0, y: 0, w: art.width, h: art.height }, score: 1, instances: [] })
      rows.push({ id: e.id, box: e.box, score: 1 })
      continue
    }
    const img = await p.read(e.states.normal!)
    const r = placePart(p.cache.place, img, { container: CONTAINER.includes(e.kind as PartKind), near })
    Object.assign(e, { box: r.box, score: r.score, instances: r.instances })
    rows.push({
      id: e.id,
      ...(r.box ? { box: [r.box.x, r.box.y, r.box.w, r.box.h].map(Math.round) } : {}),
      score: r.score,
      ...(r.instances.length ? { instances: r.instances.length + 1, gap: r.gap } : {}),
    })
    if (!r.box || r.score < PARTS_MIN_SCORE) low.push(e.id)
  }
  p.changed = true
  return {
    text: `${JSON.stringify({ placed: rows })}${low.length ? `\n要看一眼（分数低于 ${PARTS_MIN_SCORE} 或没找到）：${low.join('、')}。用 view_image 看原画那一块：画得不一样就改成从原画抠，找错了地方写 near 再找。` : ''}`,
  }
}

async function buildTool(p: PartsSession, design: Design): Promise<{ result: Result; out?: BuildOutput }> {
  const m = p.manifest
  const unplaced = m.elements.filter((e) => !e.box)
  const conceptFile = path.basename(p.conceptPath)
  // 在设计的副本上跑还原的切图、搭建、校验三步：设计本身没有进「照原画还原」，不能把还原的步骤记进去
  const d: Design = {
    ...design,
    images: [...design.images],
    components: [...design.components],
    restore: restoreFromParts(m, conceptFile),
  }
  const ctx = {
    design: d,
    art: () => artOf(p),
    store: p.store,
    thresholds: p.thresholds,
    now: p.now,
    layer: (file: string) => p.read(file),
  }
  await runStep('assets', ctx)
  // 件表里标了九宫格的：按切图量边距（切图那一步只给从原画抠的容器量）
  const nine = nineSliceIds(m)
  const byImage = new Map((d.restore?.elements ?? []).filter((e) => e.image).map((e) => [e.image!, e.id]))
  d.images = await Promise.all(
    d.images.map(async (img) => {
      const el = byImage.get(img.id)
      if (!el || !nine.has(el) || img.nineSlice) return img
      const v = img.variants[img.selected]
      const px = v ? await p.read(v.file).catch(() => undefined) : undefined
      const ns = px && detectNineSlice(px)
      return ns ? { ...img, nineSlice: ns } : img
    }),
  )
  await runStep('build', ctx)
  await runStep('verify', ctx)
  const score = d.restore?.score
  let n = 0
  walk(d.root, () => n++)
  m.status = 'built'
  p.changed = true
  const bad = (score?.items ?? []).filter((i) => !i.ok).slice(0, 12)
  return {
    result: {
      text: JSON.stringify({
        widgets: n,
        components: d.components.length,
        score: score?.total,
        passed: score?.passed,
        off: bad.map((i) => ({ widget: i.widget, why: i.why, dx: i.dx, dy: i.dy })),
        ...(unplaced.length ? { skipped: unplaced.map((e) => e.id) } : {}),
        next: '控件树已经替换成按件拼好的版本；按 off 改几处、补控件名和语义，最后截一次全图、整体对比一次模板。',
      }),
    },
    out: { root: d.root, components: d.components, images: d.images, data: d.data },
  }
}

/** 拆件工具的入口：design-mcp.ts 在这一轮的阶段允许时转过来 */
export async function callPartsTool(
  p: PartsSession,
  design: Design,
  name: string,
  a: any,
): Promise<{ result: Result; out?: BuildOutput }> {
  try {
    if (name === 'build_from_parts') {
      if (p.stage !== 'build') return { result: err('用户还没确认件：这一轮只切件、对位，确认后下一轮再拼界面') }
      return await buildTool(p, design)
    }
    if (p.stage !== 'cut') return { result: err('件已经确认了：要改件先让用户在拆件面板里点「重新拆件」') }
    if (name === 'parts_sheets') return { result: await sheetsTool(p) }
    if (name === 'crop_parts') return { result: await cropTool(p, a) }
    if (name === 'place_parts') return { result: await placeTool(p, a) }
    return { result: err(`没有这个工具：${name}`) }
  } catch (e) {
    return { result: err(`${name} 出错：${(e as Error).message}`) }
  }
}
