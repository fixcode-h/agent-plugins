import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { ConceptImage, Design } from '../../shared/design.ts'
import { t } from '../../shared/i18n.ts'
import { keySheet, sheetBlocks } from '../../shared/parts/blocks.ts'
import { PartsManifest, type PartsSheet } from '../../shared/parts/schema.ts'
import type { RestoreThresholds } from '../../shared/restore/thresholds.ts'
import { decodePng, encodePng, type Img } from '../image.ts'
import { sheetSource, type SheetCtx } from './sources.ts'
import type { PartsSession } from './tools.ts'

/**
 * 拆件接进设计对话（designs.ts 只调这里）：
 * - 模板确认后的第一轮先出拆解图（ensureSheets），再起设计 AI 切件、对位（stage cut），切完停下等用户确认；
 * - 用户确认后的那一轮（stage build）先 build_from_parts 拼界面，再照常改；之后（built）就是平常的设计对话。
 * 件表存在设计里（Design.parts），同时写一份 manifest.json 到设计目录 parts/<模板 id>/
 */

export type PartsStage = 'cut' | 'build' | 'built'

/** 这张模板现在到拆件的哪一步 */
export function partsStageOf(d: Design, concept: string): PartsStage {
  const p = d.parts
  if (!p || p.concept !== concept) return 'cut'
  return p.status === 'confirmed' ? 'build' : p.status === 'built' ? 'built' : 'cut'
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
 * 这张模板还没有件表：出拆解图、算好切块建议，记成新的件表（旧模板的件表换掉）。
 * 生图方式带不了参考图（本机 ComfyUI、Gemini 标签页）时不出，件表里写一句，设计 AI 全部从原画抠
 */
export async function ensureSheets(
  deps: PartsDeps,
  d: Design,
  tpl: ConceptImage,
  o: {
    templateFile: string
    /** 生图方式能不能带参考图（能才出拆解图） */
    canRefer: boolean
    parallel: boolean
    generate: (
      prompt: string,
      refs: string[],
      signal: AbortSignal,
      onConversation: (id: string) => void,
      onText?: (text: string) => void,
    ) => Promise<Buffer>
    progress: { want: number; got: number; text?: string }
    onItem?: SheetCtx['onItem']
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
  if (!o.canRefer) {
    m.warnings.push(t('现在的生图方式带不了参考图，没有出拆解图：所有件都从原画抠'))
  } else {
    let conversation: string | undefined
    o.progress.want = 3
    const src = sheetSource('generated')!
    const sheets = await src.sheets({
      template: o.templateFile,
      web: d.kind === 'web',
      note: o.note,
      generate: (prompt, refs, signal, onText) =>
        o.generate(prompt, refs, signal, (id) => (conversation ??= id), onText),
      onItem: o.onItem,
      store: (buf) => deps.storeImage(d, buf),
      parallel: o.parallel,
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
        m.warnings.push(t('拆解图「{id}」没出来，这一类从原画抠：{error}', { id: s.id, error: s.error ?? '' }))
        continue
      }
      const img = await readImg(deps, d.id, s.file)
      out.push({ ...s, blocks: sheetBlocks(keySheet(img)) })
    }
    m.sheets = out
    m.source = { sheets: 'generated', conversation, at: deps.now() }
    if (out.every((s) => s.error)) m.warnings.push(t('拆解图一张都没出来，所有件都从原画抠'))
  }
  d.parts = m
  await writeManifest(deps, d)
  return m
}

/** 这一轮给设计 AI 的拆件会话：件表改在副本上，这一轮结束后 finishParts 存回设计 */
export function partsSession(
  deps: PartsDeps,
  d: Design,
  stage: 'cut' | 'build',
  o: { templateFile: string; dir: string; thresholds: RestoreThresholds },
): PartsSession {
  return {
    stage,
    manifest: PartsManifest.parse(structuredClone(d.parts)),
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

/** 这一轮改了件表：存回设计；切件轮切出了东西就停下等用户确认 */
export function finishParts(d: Design, p: PartsSession | undefined) {
  if (!p?.changed) return false
  const m = p.manifest
  if (p.stage === 'cut' && m.elements.length) m.status = 'review'
  d.parts = m
  return true
}
