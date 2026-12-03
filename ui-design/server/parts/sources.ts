import type { PartsPlan, PartsSheet, SheetCategory } from '../../shared/parts/schema.ts'
import { backgroundSheetPrompt, plannedSheetPrompt } from '../../shared/parts/prompt.ts'
import { t } from '../../shared/i18n.ts'

/**
 * 部件图来源注册表：部件图那一步的图从哪来。默认 generated（用对话框下面选的生图方式，照设计 AI 列的部件清单
 * 每张一个请求并发出）；以后的「用户上传自己画的部件图」「PSD 图层直接当件」各登记一个，流程不按来源写分支
 */

export interface SheetCtx {
  /** 模板原画的本机路径 */
  template: string
  web: boolean
  /** 用户这次对部件图的要求（重出时写的意见） */
  note?: string
  /** 出一张图（参考图交给生图方式）；返回 PNG。onText 收这一张在生图那边的进度说明 */
  generate: (prompt: string, refs: string[], signal: AbortSignal, onText?: (text: string) => void) => Promise<Buffer>
  /** 设计 AI 列的部件清单：几张零部件图、每张画哪几件，背景图什么样 */
  plan: PartsPlan
  /** 同时出几张（生图方式的并发上限：设置里的并发数，只能一张张来的提供方是 1） */
  concurrency: number
  /** 存进设计的图片目录 */
  store: (buf: Buffer) => Promise<{ file: string; width: number; height: number }>
  /** 存下的图在本机的路径：后面几张零部件图拿第一张当样式参考 */
  pathOf: (file: string) => string
  onProgress?: (text: string) => void
  /** 每一张的状态：对话里按张列出进度（id 是 sheet-background、sheet-parts-1…，name 是显示名）；开始前全部先报一次 waiting */
  onItem?: (
    id: string,
    name: string,
    patch: { status: 'waiting' | 'generating' | 'done' | 'failed'; text?: string },
  ) => void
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
export const sheetName = (c: SheetCategory, index = 0, title = '') =>
  c === 'background'
    ? t('背景图')
    : index
      ? title
        ? t('零部件图 {n}：{title}', { n: index, title })
        : t('零部件图 {n}', { n: index })
      : t('零部件图')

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
    ): Promise<Omit<PartsSheet, 'blocks'>> => {
      ctx.onItem?.(id, name, { status: 'generating' })
      try {
        const buf = await ctx.generate(prompt, refs, ctx.signal, (text) =>
          ctx.onItem?.(id, name, { status: 'generating', text }),
        )
        const stored = await ctx.store(buf)
        ctx.onItem?.(id, name, { status: 'done', text: '' })
        const sheet = { id, category, ...stored, prompt }
        ctx.onSheet?.(sheet)
        return sheet
      } catch (e) {
        if (ctx.signal.aborted) throw e
        ctx.onItem?.(id, name, { status: 'failed', text: (e as Error).message })
        return { id, category, file: '', width: 0, height: 0, error: (e as Error).message, prompt }
      } finally {
        ctx.onProgress?.(t('部件图 {n}：{name}', { n: ++done, name }))
      }
    }
    const opts = { web: ctx.web, note: ctx.note }
    const parts = ctx.plan.sheets.map((sh, i) => ({
      id: `sheet-parts-${i + 1}`,
      category: 'parts' as const,
      name: sheetName('parts', i + 1, sh.title),
      sheet: sh,
    }))
    const bg = {
      id: 'sheet-background',
      category: 'background' as const,
      name: sheetName('background'),
      prompt: backgroundSheetPrompt({ ...opts, look: ctx.plan.background }),
    }
    for (const x of [...parts, bg]) ctx.onItem?.(x.id, x.name, { status: 'waiting' })
    // 第一张零部件图和背景图先同时出；其余几张拿第一张当样式参考再同时出：
    // 每张各开一个请求只看模板，画风会一张一张跑开（用户 2026-12-03 晚：样式要一致）
    type Task = () => Promise<Omit<PartsSheet, 'blocks'>>
    const runPool = async (list: Task[], width: number) => {
      let next = 0
      const res: Omit<PartsSheet, 'blocks'>[] = new Array(list.length)
      const worker = async () => {
        while (next < list.length && !ctx.signal.aborted) {
          const k = next++
          res[k] = await list[k]()
        }
      }
      await Promise.all(Array.from({ length: Math.max(1, Math.min(width, list.length)) }, worker))
      return res
    }
    const background: Task = () => one(bg.id, bg.category, bg.name, bg.prompt, [ctx.template])
    const [first, ...rest] = parts
    // 能同时出两张以上：背景图和第一张一起开始，占一个并发名额直到出完
    const bgP = ctx.concurrency >= 2 || !first ? background() : undefined
    // 停止时它会抛错：先挂个空处理，免得等第一张时成了没人接的拒绝；后面 await 照样拿到错误
    bgP?.catch(() => {})
    const head = first
      ? await one(first.id, first.category, first.name, plannedSheetPrompt(first.sheet, opts), [ctx.template])
      : undefined
    if (ctx.signal.aborted) throw new Error(t('已停止'))
    // 第一张没出来就只带模板
    const style = head?.file ? ctx.pathOf(head.file) : undefined
    const tasks: Task[] = rest.map(
      (x) => () =>
        one(x.id, x.category, x.name, plannedSheetPrompt(x.sheet, { ...opts, styleRef: !!style }), [
          ctx.template,
          ...(style ? [style] : []),
        ]),
    )
    if (!bgP) tasks.push(background)
    const done2 = await runPool(tasks, ctx.concurrency - (bgP ? 1 : 0))
    const back = bgP ? await bgP : done2.pop()
    const out = [...(head ? [head] : []), ...done2, ...(back ? [back] : [])]
    if (ctx.signal.aborted) throw new Error(t('已停止'))
    return out.filter(Boolean)
  },
})
