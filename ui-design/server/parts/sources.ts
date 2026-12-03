import type { PartsSheet, SheetCategory } from '../../shared/parts/schema.ts'
import { MAX_PART_SHEETS } from '../../shared/parts/schema.ts'
import { backgroundSheetPrompt, partsSheetPrompt } from '../../shared/parts/prompt.ts'
import { t } from '../../shared/i18n.ts'

/**
 * 部件图来源注册表：部件图那一步的图从哪来。默认 generated（用对话框下面选的生图方式，GPT 生图时在模板所在的
 * ChatGPT 对话里接着出）；以后的「用户上传自己画的部件图」「PSD 图层直接当件」各登记一个，流程不按来源写分支
 */

export interface SheetCtx {
  /** 模板原画的本机路径 */
  template: string
  web: boolean
  /** 用户这次对部件图的要求（重出时写的意见） */
  note?: string
  /** 出一张图（参考图交给生图方式）；返回 PNG。onText 收这一张在生图那边的进度说明 */
  generate: (prompt: string, refs: string[], signal: AbortSignal, onText?: (text: string) => void) => Promise<Buffer>
  /**
   * 生图方式记得住同一个对话里前面出过的图（GPT 网页版）：零部件图才能一张张接着要「还没画过的」、
   * 由它自己决定出几张；记不住的（图片 CLI）只出一张零部件图，一张里多放一些
   */
  conversational: boolean
  /** 存进设计的图片目录 */
  store: (buf: Buffer) => Promise<{ file: string; width: number; height: number }>
  onProgress?: (text: string) => void
  /** 每一张的状态：对话里按张列出进度（id 是 sheet-background、sheet-parts-1…，name 是显示名） */
  onItem?: (id: string, name: string, patch: { status: 'generating' | 'done' | 'failed'; text?: string }) => void
  /** 一张出好、存下了：页面马上切到部件图页显示它，不等整批出完 */
  onSheet?: (sheet: Omit<PartsSheet, 'blocks'>) => void
  signal: AbortSignal
}

export interface SheetSource {
  id: string
  /** 出部件图；某一张失败写在那一张的 error 上，不整体失败（那部分照原画做） */
  sheets: (ctx: SheetCtx) => Promise<Omit<PartsSheet, 'blocks'>[]>
}

const sources = new Map<string, SheetSource>()
export const registerSheetSource = (s: SheetSource) => {
  sources.set(s.id, s)
  return () => {
    if (sources.get(s.id) === s) sources.delete(s.id)
  }
}
export const sheetSource = (id: string) => sources.get(id)

/** 部件图每一类的显示名：进度列表、提示里都用它 */
export const sheetName = (c: SheetCategory, index = 0) =>
  c === 'background' ? t('背景图') : index ? t('零部件图 {n}', { n: index }) : t('零部件图')

/** 一张零部件图最多放几个部件（用户 2026-12-03：一张别放太多）；记不住对话的生图方式只出一张，放多些 */
const PER_SHEET = 8
const PER_SHEET_SINGLE = 24

registerSheetSource({
  id: 'generated',
  sheets: async (ctx) => {
    let done = 0
    const one = async (
      id: string,
      category: SheetCategory,
      name: string,
      prompt: string,
      refs: string[],
      /** 出不来就当「画完了」（零部件图第 2 张起：出图工具回 DONE 不出图） */
      endIfEmpty = false,
    ): Promise<Omit<PartsSheet, 'blocks'> | undefined> => {
      ctx.onItem?.(id, name, { status: 'generating' })
      try {
        const buf = await ctx.generate(prompt, refs, ctx.signal, (text) =>
          ctx.onItem?.(id, name, { status: 'generating', text }),
        )
        const stored = await ctx.store(buf)
        ctx.onItem?.(id, name, { status: 'done', text: '' })
        const sheet = { id, category, ...stored }
        ctx.onSheet?.(sheet)
        return sheet
      } catch (e) {
        if (ctx.signal.aborted) throw e
        if (endIfEmpty) {
          ctx.onItem?.(id, name, { status: 'done', text: t('出图工具说部件都画完了') })
          return undefined
        }
        ctx.onItem?.(id, name, { status: 'failed', text: (e as Error).message })
        return { id, category, file: '', width: 0, height: 0, error: (e as Error).message }
      } finally {
        ctx.onProgress?.(t('部件图 {n}：{name}', { n: ++done, name }))
      }
    }
    const perSheet = ctx.conversational ? PER_SHEET : PER_SHEET_SINGLE
    const opts = { web: ctx.web, note: ctx.note, perSheet }
    // 一张张出、都在同一个出图对话里：零部件图要接着问「还有没有没画的」，并发会被分到不同的对话、记不住前面画过什么。
    // 背景图放最后，不打断零部件图的连续
    const out: Omit<PartsSheet, 'blocks'>[] = []
    const first = await one('sheet-parts-1', 'parts', sheetName('parts', 1), partsSheetPrompt(1, opts), [ctx.template])
    if (first) out.push(first)
    if (ctx.conversational && !first?.error)
      for (let i = 2; i <= MAX_PART_SHEETS; i++) {
        const next = await one(`sheet-parts-${i}`, 'parts', sheetName('parts', i), partsSheetPrompt(i, opts), [], true)
        if (!next || next.error) break
        out.push(next)
      }
    const bg = await one('sheet-background', 'background', sheetName('background'), backgroundSheetPrompt(opts), [
      ctx.template,
    ])
    if (bg) out.push(bg)
    return out
  },
})
