import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { ConceptImage, Design } from '../../shared/design.ts'
import { t } from '../../shared/i18n.ts'
import { keySheet, sheetBlocks } from '../../shared/parts/blocks.ts'
import { PartsManifest, type PartRef, type PartsPlan, type PartsSheet } from '../../shared/parts/schema.ts'
import { cutFromSheet, unionBox } from '../../shared/parts/cut.ts'
import type { RestoreThresholds } from '../../shared/restore/thresholds.ts'
import { decodePng, encodePng, type Img } from '../image.ts'
import { sheetSource, type SheetCtx } from './sources.ts'
import type { PartsSession } from './tools.ts'

/**
 * 五步流程（原画 → 部件图 → 白模 → 生图 → 导出，用户 2026-12-03 定）接进设计对话（designs.ts 只调这里）：
 * - 模板确认后先出部件图（ensureSheets：零部件图若干张 + 背景图一张），再起设计 AI 搭白模（stage white），搭完停下等用户；
 * - 用户确认白模后的那一轮（stage images）AI 列切图、每张照部件图那一块重画；出完面板让 AI 校对一次，之后（built）就是平常的设计对话。
 * 件表存在设计里（Design.parts），同时写一份 manifest.json 到设计目录 parts/<模板 id>/
 */

export type PartsStage = 'plan' | 'white' | 'images' | 'built'

/** 这张模板现在到五步流程的哪一步（还没有部件图：plan，这一轮 AI 先列部件清单，面板照清单并发出部件图） */
export function partsStageOf(d: Design, concept: string): PartsStage {
  const p = d.parts
  if (!p || p.concept !== concept) return 'plan'
  return p.status === 'confirmed' ? 'images' : p.status === 'built' ? 'built' : 'white'
}

export interface PartsDeps {
  imagesDir: (id: string) => string
  /** 拆件包的目录：<设计目录>/parts/<模板 id> */
  partsDir: (id: string, concept: string) => string
  storeImage: (d: Design, buf: Buffer) => Promise<{ file: string; width: number; height: number }>
  now: () => string
}

export async function writeManifest(deps: PartsDeps, d: Design) {
  if (!d.parts) return
  const dir = deps.partsDir(d.id, d.parts.concept)
  await mkdir(dir, { recursive: true })
  await writeFile(path.join(dir, 'manifest.json'), JSON.stringify(d.parts, null, 2))
}

const readImg = async (deps: PartsDeps, id: string, file: string) => {
  const img = decodePng(await readFile(path.join(deps.imagesDir(id), path.basename(file))))
  if (!img) throw new Error(t('图片不是 PNG，读不出来：{file}', { file }))
  return img
}

/**
 * 这张模板还没有件表：出部件图、算好每块的框，记成新的件表（旧模板的件表换掉）。
 * 生图方式带不了参考图（本机 ComfyUI、Gemini 标签页）时不出，件表里写一句，设计 AI 全部从原画抠
 */
export async function ensureSheets(
  deps: PartsDeps,
  d: Design,
  tpl: ConceptImage,
  o: {
    templateFile: string
    /** 生图方式能不能带参考图（能才出部件图） */
    canRefer: boolean
    /** 设计 AI 列的部件清单（没有就不出，比如生图方式带不了参考图） */
    plan?: PartsPlan
    /** 同时出几张 */
    concurrency: number
    generate: (
      prompt: string,
      refs: string[],
      signal: AbortSignal,
      onConversation: (id: string) => void,
      onText?: (text: string) => void,
    ) => Promise<Buffer>
    progress: { want: number; got: number; text?: string }
    onItem?: SheetCtx['onItem']
    onSheet?: SheetCtx['onSheet']
    signal: AbortSignal
    note?: string
  },
) {
  if (d.parts?.concept === tpl.id) return d.parts
  const m = PartsManifest.parse({
    concept: tpl.id,
    art: { width: tpl.width || d.designSize.X, height: tpl.height || d.designSize.Y },
    designSize: d.designSize,
    source: { sheets: 'none', at: deps.now() },
  })
  if (!o.canRefer || !o.plan) {
    m.warnings.push(t('现在的生图方式带不了参考图，没有出部件图：白模和生图都照原画做'))
  } else {
    let conversation: string | undefined
    o.progress.want = o.plan.sheets.length + 1
    const src = sheetSource('generated')!
    const sheets = await src.sheets({
      template: o.templateFile,
      web: d.kind === 'web',
      note: o.note,
      generate: (prompt, refs, signal, onText) =>
        o.generate(prompt, refs, signal, (id) => (conversation ??= id), onText),
      onItem: o.onItem,
      onSheet: o.onSheet,
      store: (buf) => deps.storeImage(d, buf),
      pathOf: (file) => path.join(deps.imagesDir(d.id), path.basename(file)),
      plan: o.plan,
      concurrency: o.concurrency,
      onProgress: (text) => {
        o.progress.got++
        o.progress.text = text
      },
      signal: o.signal,
    })
    const out: PartsSheet[] = []
    for (const s of sheets) {
      if (s.error || !s.file) {
        out.push({ ...s, blocks: [] })
        m.warnings.push(t('部件图「{id}」没出来，这部分照原画做：{error}', { id: s.id, error: s.error ?? '' }))
        continue
      }
      // 背景图整张就是一件，不切块
      if (s.category === 'background') {
        out.push({ ...s, blocks: [] })
        continue
      }
      const img = await readImg(deps, d.id, s.file)
      out.push({ ...s, blocks: sheetBlocks(keySheet(img)) })
    }
    m.sheets = out
    m.source = { sheets: 'generated', conversation, at: deps.now() }
    if (out.every((s) => s.error)) m.warnings.push(t('部件图一张都没出来，白模和生图都照原画做'))
  }
  d.parts = m
  await writeManifest(deps, d)
  return m
}

/**
 * 按标注重出一张部件图（用户在部件图上标了要改的地方，2026-12-03）：照出这张时的描述再画一次，
 * 参考图是模板原画和这张现在的样子，标注的意见写进描述。成了就换掉件表里的这一张、重算块；块编号会变，
 * 已经照旧块出的切图不动（要换让 AI 重出）
 */
export async function redoSheet(
  deps: PartsDeps,
  d: Design,
  sheetId: string,
  o: {
    templateFile: string
    /** 标注换成的文字（regionsText） */
    fixes: string
    generate: (prompt: string, refs: string[], signal: AbortSignal) => Promise<Buffer>
    signal: AbortSignal
  },
): Promise<PartsSheet> {
  const m = d.parts
  const old = m?.sheets.find((s) => s.id === sheetId)
  if (!m || !old) throw new Error(t('没有这张部件图：{id}', { id: sheetId }))
  // 早期的件表没记描述：按类别给一句通用的（关键词 UI PARTS SHEETS 和出部件图的描述一致）
  const base =
    old.prompt ??
    (old.category === 'background'
      ? 'Draw the BACKGROUND image of the UI shown in the first reference image, with all UI elements removed.'
      : 'Draw ONE image of the UI PARTS SHEETS made from the UI in the first reference image: the parts laid out separately on a transparent background, no text.')
  const prompt = [
    base,
    '',
    old.file
      ? 'The SECOND reference image is the current version of this sheet. Redraw it with the same layout, the same parts in the same order and the same style, and apply these fixes:'
      : 'Apply these fixes:',
    o.fixes,
  ].join('\n')
  const refs = [o.templateFile, ...(old.file ? [path.join(deps.imagesDir(d.id), path.basename(old.file))] : [])]
  const buf = await o.generate(prompt, refs, o.signal)
  const stored = await deps.storeImage(d, buf)
  const blocks = old.category === 'background' ? [] : sheetBlocks(keySheet(await readImg(deps, d.id, stored.file)))
  const sheet: PartsSheet = { id: old.id, category: old.category, ...stored, blocks, prompt: old.prompt }
  m.sheets = m.sheets.map((s) => (s.id === old.id ? sheet : s))
  m.warnings = m.warnings.filter((w) => !w.includes(`「${old.id}」`))
  await writeManifest(deps, d)
  return sheet
}

/** 这一轮给设计 AI 的部件图会话：件表改在副本上，这一轮结束后 finishParts 存回设计 */
export function partsSession(
  deps: PartsDeps,
  d: Design,
  stage: PartsStage,
  o: { templateFile: string; dir: string; thresholds: RestoreThresholds; tpl: ConceptImage },
): PartsSession {
  return {
    stage,
    // 列清单轮还没有件表：先给一张空的，清单记在会话上（plan），这一轮结束面板照它出部件图
    manifest:
      d.parts?.concept === o.tpl.id
        ? PartsManifest.parse(structuredClone(d.parts))
        : PartsManifest.parse({
            concept: o.tpl.id,
            art: { width: o.tpl.width || d.designSize.X, height: o.tpl.height || d.designSize.Y },
            designSize: d.designSize,
          }),
    conceptPath: o.templateFile,
    read: (file) => readImg(deps, d.id, file),
    store: (img: Img) => deps.storeImage(d, encodePng(img)),
    dir: o.dir,
    thresholds: o.thresholds,
    now: deps.now,
    changed: false,
    cache: { keyed: new Map() },
  }
}

/** 这一轮结束：白模轮改了控件树就记成「白模搭好了，等用户确认」；改了件表的存回设计 */
export function finishParts(d: Design, p: PartsSession | undefined, treeChanged: boolean) {
  // 列清单轮的件表是空的占位：清单由 endTurn 交给出部件图，出好才存件表
  if (!p || p.stage === 'plan') return false
  const m = p.manifest
  if (p.stage === 'white' && treeChanged && m.status !== 'review') {
    m.status = 'review'
    p.changed = true
  }
  if (!p.changed) return false
  d.parts = m
  return true
}

/** 部件图上的一块（PartRef）：去掉底、裁出来的 PNG，生图时当第一张参考图；背景图不写块就是整张 */
/** 部件出图方式（插件设置 partImageMode）：redraw 全部按精确尺寸重画（默认）；auto 部件图那块够清楚就直接截取 */
export const partImageMode = (config: Record<string, unknown> | undefined): 'redraw' | 'auto' =>
  config?.partImageMode === 'auto' ? 'auto' : 'redraw'

/** 截下来的那块够不够清楚直接用：宽高都不小于图片位的 70%（再小放大会糊，交给生图重画） */
export function partCropUsable(png: Buffer, want: { width: number; height: number }) {
  const img = decodePng(png)
  return !!img && img.width >= want.width * 0.7 && img.height >= want.height * 0.7
}

export async function partCropPng(deps: PartsDeps, d: Design, ref: PartRef): Promise<Buffer | undefined> {
  const sh = d.parts?.sheets.find((s) => s.id === ref.sheet)
  if (!sh?.file) return undefined
  const img = await readImg(deps, d.id, sh.file)
  if (sh.category === 'background' && !ref.blocks?.length && !ref.box) return encodePng(img)
  const picked = ref.blocks?.length ? sh.blocks.filter((b) => ref.blocks!.includes(b.n)) : []
  const region = ref.box ?? (picked.length ? unionBox(picked) : undefined)
  if (!region) return undefined
  const cut = cutFromSheet(keySheet(img), region)
  return cut ? encodePng(cut) : undefined
}
