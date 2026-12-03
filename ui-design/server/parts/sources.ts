import type { PartsSheet, SheetCategory } from '../../shared/parts/schema.ts'
import { SHEET_CATEGORIES } from '../../shared/parts/schema.ts'
import { sheetPrompt } from '../../shared/parts/prompt.ts'
import { t } from '../../shared/i18n.ts'

/**
 * 拆解图来源注册表：拆件那一步的拆解图从哪来。默认 generated（用对话框下面选的生图方式，GPT 生图时在模板所在的
 * ChatGPT 对话里接着出）；以后的「用户上传自己画的拆解图」「PSD 图层直接当件」各登记一个，拆件流程不按来源写分支
 */

export interface SheetCtx {
  /** 模板原画的本机路径 */
  template: string
  web: boolean
  /** 用户这次对拆解图的要求（重出时写的意见） */
  note?: string
  /** 只出这几类（重出某一张）；不给就全部 */
  only?: SheetCategory[]
  /** 出一张图（参考图交给生图方式）；返回 PNG。onText 收这一张在生图那边的进度说明 */
  generate: (prompt: string, refs: string[], signal: AbortSignal, onText?: (text: string) => void) => Promise<Buffer>
  /** 存进设计的图片目录 */
  store: (buf: Buffer) => Promise<{ file: string; width: number; height: number }>
  /** 几张能不能同时出 */
  parallel: boolean
  onProgress?: (text: string) => void
  /** 每一张的状态：对话里按张列出进度（用户 2026-12-03 要看详情） */
  onItem?: (category: SheetCategory, patch: { status: 'generating' | 'done' | 'failed'; text?: string }) => void
  signal: AbortSignal
}

export interface SheetSource {
  id: string
  /** 出拆解图；某一张失败写在那一张的 error 上，不整体失败（那一类让 AI 从原画抠） */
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

/** 拆解图每一类的显示名：进度列表、提示里都用它 */
export const sheetName = (c: SheetCategory) => NAME[c]()
const NAME: Record<SheetCategory, () => string> = {
  large: () => t('大件'),
  medium: () => t('中件'),
  icon: () => t('图标'),
}

registerSheetSource({
  id: 'generated',
  sheets: async (ctx) => {
    const list = ctx.only?.length ? ctx.only : [...SHEET_CATEGORIES]
    let done = 0
    const one = async (category: SheetCategory): Promise<Omit<PartsSheet, 'blocks'>> => {
      const id = `sheet-${category}`
      ctx.onItem?.(category, { status: 'generating' })
      try {
        const buf = await ctx.generate(
          sheetPrompt(category, { web: ctx.web, note: ctx.note }),
          [ctx.template],
          ctx.signal,
          (text) => ctx.onItem?.(category, { status: 'generating', text }),
        )
        const stored = await ctx.store(buf)
        ctx.onItem?.(category, { status: 'done', text: '' })
        return { id, category, ...stored }
      } catch (e) {
        if (ctx.signal.aborted) throw e
        ctx.onItem?.(category, { status: 'failed', text: (e as Error).message })
        return { id, category, file: '', width: 0, height: 0, error: (e as Error).message }
      } finally {
        ctx.onProgress?.(t('拆解图 {n}/{total}：{name}', { n: ++done, total: list.length, name: NAME[category]() }))
      }
    }
    if (ctx.parallel) return Promise.all(list.map(one))
    const out: Omit<PartsSheet, 'blocks'>[] = []
    for (const c of list) out.push(await one(c))
    return out
  },
})
