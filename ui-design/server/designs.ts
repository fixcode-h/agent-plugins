import { Hono, type Context } from 'hono'
import { cp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { z } from 'zod'
import { extractJson } from '../shared/assist.ts'
import { openDesignSession, sessionTools, type ConceptRequest } from './design-mcp.ts'
import { DESIGN_SUMMARY } from './design-tool-guides.ts'
import type { PluginRun, PluginRunSkip, PluginRunTools, PluginTasks } from '../../sdk/server.ts'
import { DesignCaptures } from './design-capture.ts'
import { HeadlessPages } from './headless.ts'
import { normalizeSlices, resetStuckImages, restoredVariants, templateCrop, templateImg2Img } from './design-images.ts'
import { treeChanges } from '../shared/design-diff.ts'
import { EXPORT_MARK, pickExportDir } from './design-export-dir.ts'
import { designExporter } from './design-export.ts'
import { versionMeta, versionStore } from './design-versions.ts'
import { withToken } from './auth.ts'

import { getCli } from '../shared/clis.ts'
import {
  Design,
  annotationText,
  widgetCitationText,
  DesignChatInput,
  DesignProject,
  DesignProjectInput,
  AiStyle,
  buildStyleExtractPrompt,
  DesignDoc,
  DesignImage,
  GenerateImageInput,
  InpaintConceptInput,
  NewDesignInput,
  AiPrompts,
  PromptAiInput,
  buildPromptAiPrompt,
  buildDesignHint,
  buildDesignTurnNote,
  DesignTurnInput,
  conceptPrompt,
  conceptTarget,
  emptyConcept,
  nextConceptId,
  emptyRoot,
  hasMask,
  imagePrompt,
  imageRevisionText,
  type DesignKind,
  localPrompts,
  type ConceptImage,
  type ConceptState,
  SHEET_MAX_ICONS,
  SHEET_MAX_SIDE,
  sheetGrid,
  sheetPrompt,
  importComponent,
  applyVersion,
  type ProjectComponents,
  projectPromptText,
  AiDesignResult,
  resolveDesignResult,
  type CaptureRequest,
  type DesignJob,
  type DesignMeta,
  type ImageJobItem,
  ImageSource,
} from '../shared/design.ts'
import type { Project } from '../shared/schema.ts'
import { agentRun, cliSettings, defaultCli } from '../shared/settings.ts'
import { fixImageTints, migrateGrids, normalizeTree, uniqueName } from '../shared/umg.ts'
import { getLang, t } from '../shared/i18n.ts'
import { resolveTextLang, textLangLine } from '../shared/concept/text-lang.ts'
import { askSession, askingScopes } from './asks.ts'
import {
  isWebSource,
  recordKind,
  refersImages,
  webCanEdit,
  webEdit,
  webGenerate,
  webParallel,
} from './design-web-image.ts'
import { directPlan, editRegions, regionsText } from '../shared/concept/direct.ts'
import { imageProviders } from './image-gen/providers.ts'
import { localGenerate } from './comfy.ts'
import { imageUse, type WorkflowUse } from '../shared/local-image.ts'
import type { MossLayoutItem } from '../shared/moss.ts'
import { designLayoutItems } from '../shared/moss-design.ts'
import { invokeCli, type CliControl } from './exec/invoke.ts'
import { decodePng, encodePng, maskImage, normalizeGenerated, sliceSheet } from './image.ts'
import { cropTemplateFile, pickRefined, templatePartCrops } from './design-crop.ts'
import { cliGenerate } from './design-cli-image.ts'
import { restoreRoutes } from './design-restore.ts'
import { restoreRunning, unstick } from '../shared/restore/schema.ts'
import {
  ensureSheets,
  finishParts,
  partCropPng,
  partCropUsable,
  partImageMode,
  partsSession,
  partsStageOf,
  redoSheet,
  writeManifest,
  type PartsDeps,
} from './parts/flow.ts'
import './parts/sources.ts'
import { BUILTIN_STYLES } from '../shared/styles.ts'
import { childEnv } from './exec/process.ts'
import { log } from './log.ts'
import { getSettings } from './settings.ts'
import { DATA_DIR, readJson, writeJsonAtomic } from './store.ts'
import { loadStyles } from './styles.ts'
import { clipTranscript, saveTextUpload } from './uploads.ts'
import { withAttachments } from '../shared/task.ts'
import { buildDesignAnalysisPrompt } from '../shared/design-analysis.ts'
import { imageSize } from './zip.ts'
import { PartsManifest, type PartsPlan } from '../shared/parts/schema.ts'
import { designPusher } from './design-push.ts'
import { ImageProcessInput } from '../shared/image-tools/schema.ts'
import { processDesignImage } from './image-tools/design-image.ts'

/**
 * UI 设计：每个设计一个 JSON（designs/<id>.json），生成和上传的图片放在 designs/<id>/images/。
 * 和任务分开存放，侧栏也分开列。
 */
// 插件的数据目录（plugin-data/ui-design/designs，server/index.ts 启动时设好）；没设时是面板以前的位置，单测用
let DIR = path.join(DATA_DIR, 'designs')
export const setDesignsDir = (dir: string) => {
  DIR = dir
}
const fileOf = (id: string) => path.join(DIR, `${id}.json`)
const imagesDir = (id: string) => path.join(DIR, id, 'images')
/** 版本单独存一个文件：设计文件页面每秒都要取，不能带着所有历史版本 */
const versionsFile = (id: string) => path.join(DIR, id, 'versions.json')
// 下划线开头，和设计文件（<id>.json）区分开
const PROJECTS_FILE = () => path.join(DIR, '_projects.json')

type Lister<T> = { get(id: string): Promise<T | null>; list(): Promise<T[]> }
const isImageFile = (x: { mime: string; name: string }) =>
  /^image\//.test(x.mime) || /\.(png|jpe?g|gif|webp)$/i.test(x.name)

type Job = DesignJob & {
  abort: AbortController
  /** 生成图片时：把一张图排进这一轮的队列（点了「重试」或「再生成」）；不在生成图片时没有 */
  enqueue?: (img: DesignImage, revision?: string) => void
  /** 审批和提问放在哪个会话下（design:<设计 id>），页面按它取回来显示 */
  scope: string
  /** AI 正在改设计时控制 CLI：把用户新说的话补充给这一轮 */
  control?: CliControl
  /** 这一轮列出的图标表：图片 id → sheet，生成图片时同一个 sheet 的图标一起生成 */
  sheets?: Map<string, string>
  /** 点了「精修」的图：有模板也照着抠出来的那块重新画，不再直接抠 */
  refine?: Set<string>
  /** 这一轮从拆件图里切好的图：图片 id → PNG 和对上的分数；没对上的照旧从模板抠 */
  partCrops?: Map<string, { png: Buffer; score: number }>
}

const now = () => new Date().toISOString()
/** 设计对话的 task.plugin（清单 taskModes 登记的，网页的 taskPlugin 也是它） */
export const DESIGN_MODE = 'ui-design.design'
const meta = (d: Design): DesignMeta => ({
  id: d.id,
  projectId: d.projectId,
  kind: d.kind,
  title: d.title,
  createdAt: d.createdAt,
  updatedAt: d.updatedAt,
})

export function designsApi(deps: {
  projects: Lister<Project>
  /** 启动后读 UI 项目时，把还没归属的归到面板项目（只做一次，design-owners.ts）；改了返回 true */
  adopt?: (list: DesignProject[]) => Promise<boolean>
  /** UI 项目归到某个面板项目时，在那个项目里打开 UI 设计（不然从项目工具找不到） */
  enable?: (projectId: string) => Promise<void>
  /** 面板的对话（插件接口 23）：设计对话建在面板里；旧面板没有，单测不给 */
  tasks?: PluginTasks
  /** 推给页面（插件接口 7 的 ctx.pages.push）：设计变了页面再取一次；单测不给 */
  push?: (event: string, data: unknown) => number
  /** 插件设置（plugin.json 的 settings，ctx.config）：部件出图方式等；单测不给按默认 */
  config?: () => Record<string, unknown>
}) {
  const cache = new Map<string, Design>()
  let loaded = false
  const writing = new Map<string, Promise<void>>()
  const pusher = designPusher(deps.push)
  /** 作业登记进来就盯着它的进度推给页面（design-push.ts），页面不用猜什么时候该拉 */
  const jobs = new (class extends Map<string, Job> {
    override set(id: string, job: Job) {
      super.set(id, job)
      pusher.watch(
        id,
        () => JSON.stringify({ ...view(job), preview: undefined }),
        () => job.status === 'running',
      )
      return this
    }
  })()
  // 设计页没打开时，截图交给无头浏览器里的截图页（同一个画布组件）；
  // 正式版前端由面板自己托管，开发时由 Vite（5173）服务，AGENT_PANEL_WEB_URL 可以改
  const headless = new HeadlessPages({
    url: (id) => {
      const prod = process.env.NODE_ENV === 'production' || process.argv.includes('--prod')
      const base =
        process.env.AGENT_PANEL_WEB_URL ||
        (prod ? `http://127.0.0.1:${process.env.PORT ?? 8787}` : 'http://localhost:5173')
      // 插件不带外壳的独立页（面板插件接口 4）：只挂截图组件
      return `${withToken(base.replace(/\/+$/, ''))}#/pbare/ui-design/capture/${encodeURIComponent(id)}`
    },
  })
  const versions = versionStore(versionsFile, now)
  const addVersion = versions.add
  const captures = new DesignCaptures({ onNoPage: (id) => headless.ensure(id) })
  // 导出 UE / 网页 / React 的打包，见 design-export.ts
  const { exportFiles, reactExport, buildExport } = designExporter(imagesDir)
  const bad = (c: Context, error: string, status: 400 | 404 | 409 = 400) => c.json({ error }, status)

  async function loadAll() {
    if (loaded) return
    await mkdir(DIR, { recursive: true })
    for (const f of await readdir(DIR)) {
      if (!f.endsWith('.json') || f.startsWith('_')) continue
      const raw = await readJson(path.join(DIR, f))
      const p = Design.safeParse(raw)
      if (p.success) {
        const d = p.data as Design
        cache.set(
          d.id,
          normalizeSlices({
            ...d,
            // 图片按钮的悬停、按下着色以前留着默认深灰，读进来时改回白色（fixImageTints）
            root: fixImageTints(migrateGrids(d.root)),
            components: d.components.map((c) => ({ ...c, Root: fixImageTints(migrateGrids(c.Root)) })),
            images: resetStuckImages(d.images),
          }),
        )
        unstick(d.restore, t('面板重启，这一步被打断了，请重新运行'))
      } else log.warn('designs', `设计文件格式不对，跳过：${f}`)
    }
    loaded = true
  }
  // ---- UI 设计的项目 ----
  let projects: DesignProject[] | null = null
  async function loadProjects() {
    if (projects) return projects
    await loadAll()
    const raw = await readJson(PROJECTS_FILE())
    if (Array.isArray(raw)) projects = raw.flatMap((x) => DesignProject.safeParse(x).data ?? [])
    else {
      // 第一版的设计挂在 Agent 的项目下：按原来的项目建同名的设计项目，id 不变，设计不用改
      projects = []
      for (const pid of new Set([...cache.values()].map((d) => d.projectId))) {
        const old = await deps.projects.get(pid)
        const at = now()
        projects.push({
          id: pid,
          name: old?.name ?? t('未分类'),
          path: old?.path ?? '',
          owner: old ? pid : '',
          prompts: [],
          createdAt: at,
          updatedAt: at,
        })
      }
      await saveProjects()
    }
    if (deps.adopt && (await deps.adopt(projects))) await saveProjects()
    return projects
  }
  const saveProjects = () => writeJsonAtomic(PROJECTS_FILE(), projects ?? [], true)

  async function removeDesign(d: Design) {
    jobs.get(d.id)?.abort.abort()
    jobs.delete(d.id)
    cache.delete(d.id)
    await writing.get(d.id)?.catch(() => {})
    await rm(fileOf(d.id), { force: true })
    await rm(path.join(DIR, d.id), { recursive: true, force: true })
  }

  async function get(id: string) {
    await loadAll()
    return cache.get(id)
  }
  /** 同一个设计的写入串行；每次写最新的内容 */
  function save(d: Design, touch = true) {
    if (touch) d.updatedAt = now()
    cache.set(d.id, d)
    pusher.changed(d.id)
    const prev = writing.get(d.id) ?? Promise.resolve()
    const next = prev.catch(() => {}).then(() => writeJsonAtomic(fileOf(d.id), cache.get(d.id), true))
    writing.set(d.id, next)
    return next
  }

  async function storeImage(d: Design, buf: Buffer) {
    const info = imageSize(buf)
    if (!info) throw new Error(t('不是能识别的图片（支持 PNG、JPEG、WebP、GIF）'))
    const file = `${randomUUID().slice(0, 12)}.${info.ext}`
    await mkdir(imagesDir(d.id), { recursive: true })
    await writeFile(path.join(imagesDir(d.id), file), buf)
    return { file, width: info.width, height: info.height }
  }

  // ---- 生成图片 ----

  const withRevision = (prompt: string, revision: string) =>
    revision.trim() ? `${prompt}\n\n${revision.trim()}` : prompt

  const conceptOf = (d: Design): ConceptState => d.concept ?? emptyConcept()
  /** 往对话里记一条系统提示（出错、改了做法）：Agent 执行里的错误都要让用户看到，不能只写日志 */
  function systemNote(id: string, text: string, error = true) {
    const dd = cache.get(id)
    if (!dd) return
    // 设计对话在面板里（插件接口 23）：写进那个对话
    if (dd.taskId && deps.tasks) {
      void deps.tasks
        .note(dd.taskId, { text, error })
        .catch((e) => log.warn('designs', '往设计对话里写说明失败', { id, error: (e as Error).message }))
      return
    }
    dd.messages.push({ id: randomUUID(), role: 'system', text, at: now(), ...(error ? { error: true } : {}) })
    void save(dd)
  }
  const conceptFile = (d: Design, id: string) => {
    const c = conceptOf(d).images.find((i) => i.id === id)
    return c ? path.join(imagesDir(d.id), c.file) : undefined
  }
  const partsDeps: PartsDeps = {
    imagesDir,
    partsDir: (id, concept) => path.join(DIR, id, 'parts', concept),
    storeImage,
    now,
  }
  /**
   * 白模轮开始前：这张模板还没有部件图就先出（零部件图若干张 + 背景图，同一个出图对话里一张张出），算好每块的框。
   * 出图进度和出原画一样显示在对话里；某一张失败不卡流程，那一类让设计 AI 从原画抠
   */
  /** 出一张部件图：照设置里的生图方式出一张，带参考图（出部件图、按标注重出一张共用） */
  function sheetGenerator(cur: Design, source: ImageSource, job: Job, progress: { text?: string }) {
    return async (
      prompt: string,
      refs: string[],
      signal: AbortSignal,
      onConversation?: (id: string) => void,
      onText?: (text: string) => void,
    ) => {
      let got: Buffer | undefined
      const rest = isWebSource(source)
        ? await webGenerate(
            source,
            {
              prompt,
              count: 1,
              chroma: false,
              concurrency: (await getSettings()).imageGen.concurrency,
              references: refs,
              owner: `ui-design:${cur.id}`,
              purpose: 'parts',
              onConversation,
              onProgress: (text) => {
                progress.text = text
                onText?.(text)
              },
              onImage: (b) => (got ??= b),
            },
            signal,
          )
        : await cliGenerate(prompt, 1, job, (b) => (got ??= b), refs)
      got ??= rest[0]
      if (!got) throw new Error(t('没有取到图片'))
      return got
    }
  }

  async function prepareSheets(d: Design, tpl: ConceptImage, source: ImageSource, job: Job, plan: PartsPlan) {
    const cur = cache.get(d.id)!
    if (cur.parts?.concept === tpl.id) return
    const progress = { want: 0, got: 0, text: undefined as string | undefined }
    job.phase = 'parts'
    job.concepts = progress
    // 每一张部件图一行进度（和生成切图一样列在对话里）：零部件图几张由出图工具定，出到哪张加哪行，背景图最后
    const items: ImageJobItem[] = []
    job.images = refersImages(source) ? items : undefined
    // 出好一张就放进作业的临时件表（推给页面）：页面切到「部件图」页、出一张显示一张（用户 2026-12-03：出部件图时还停在原画上）
    const live = PartsManifest.parse({
      concept: tpl.id,
      art: { width: tpl.width || cur.designSize.X, height: tpl.height || cur.designSize.Y },
      designSize: cur.designSize,
      // 来源记成 live：页面据此知道这是还在出的临时件表（提示语说「在出部件图」，不说「在搭白模」）
      source: { sheets: 'live', at: '' },
    })
    job.partsLive = live
    try {
      await ensureSheets(partsDeps, cur, tpl, {
        templateFile: conceptFile(cur, tpl.id)!,
        canRefer: refersImages(source),
        plan,
        concurrency: await imageConcurrency(source),
        onItem: (id, name, patch) => {
          let it = items.find((x) => x.id === id)
          if (!it) {
            it = { id, name, status: 'waiting', got: 0, want: 1 }
            items.push(it)
            progress.want = Math.max(progress.want, items.length)
          }
          it.status = patch.status
          if (patch.text !== undefined) it.text = patch.text || undefined
          if (patch.status === 'done') it.got = 1
        },
        onSheet: (s) => {
          // 背景图排在零部件图后面，和出完后的件表顺序一致
          live.sheets = [...live.sheets, { ...s, blocks: [] }].sort(
            (a, b) => Number(a.category === 'background') - Number(b.category === 'background'),
          )
        },
        generate: sheetGenerator(cur, source, job, progress),
        progress,
        signal: job.abort.signal,
      })
      await save(cur)
      // 部件图出图失败也要让用户看到（不悄悄降级成照原画做）
      const failed = cur.parts?.sheets.filter((x) => x.error) ?? []
      if (failed.length)
        systemNote(
          d.id,
          t('有 {n} 张部件图没出来，这部分照原画做：{error}', {
            n: failed.length,
            error: [...new Set(failed.map((x) => x.error))].join('\n'),
          }),
        )
    } finally {
      job.phase = 'design'
      job.concepts = undefined
      job.images = undefined
      job.partsLive = undefined
    }
  }
  /**
   * 确认的原画模板：生成切图时作为参考图交给图片模型，切图的画风、材质、配色和模板一致。
   * 图片 CLI 和网页生图提供方能带参考图，浏览器标签页（Gemini）只能靠文字描述
   */
  const templateRef = (d: Design, source: ImageSource) => {
    const c = conceptOf(cache.get(d.id) ?? d)
    return refersImages(source) && c.approved ? conceptFile(cache.get(d.id) ?? d, c.approved) : undefined
  }

  /** 项目提示词的英文：这个项目里每张图都带上 */
  async function projectStyle(d: Design) {
    const p = (await loadProjects()).find((x) => x.id === d.projectId)
    return projectPromptText(p?.prompts ?? [])
  }

  /**
   * 收图：每取回一版就存下来、马上换到设计里（页面轮询时就能看到）。第一版到了就选中它，之后的几版作为备选。
   * 存之前精确变成设计里要的宽高（模型出图的尺寸和比例不由我们定），透明的图抠掉绿底、裁掉空白
   */
  function variantSink(d: Design, img: DesignImage, source: ImageSource, item: ImageJobItem) {
    const cur = () => cache.get(d.id)!.images.find((i) => i.id === img.id)
    const set = (patch: Partial<DesignImage>) => {
      const dd = cache.get(d.id)!
      dd.images = dd.images.map((i) => (i.id === img.id ? { ...i, ...patch } : i))
      normalizeSlices(dd)
      void save(dd)
    }
    let first = -1
    let chain = Promise.resolve()
    // 存图失败的原因：取到了图却存不下时，报给用户的是这个，不是笼统的「没有取到图片」
    let saveError = ''
    const kind = recordKind(source)
    const add = (buf: Buffer, exact = false, meta: { source?: 'crop'; score?: number } = {}) => {
      chain = chain
        .then(async () => {
          const want = cur() ?? img
          const s = await storeImage(cache.get(d.id)!, exact ? buf : normalizeGenerated(buf, want))
          const variants = [
            ...(cur()?.variants ?? []),
            { ...s, source: meta.source ?? kind, at: now(), score: meta.score },
          ]
          if (first < 0) first = variants.length - 1
          set({ variants, selected: first })
          item.got++
        })
        .catch((e) => {
          saveError = t('保存生成的图片失败：{error}', { error: (e as Error).message })
          log.warn('designs', '保存生成的图片失败', { error: (e as Error).message })
        })
    }
    return { set, add, done: () => chain, error: () => saveError }
  }

  /** 精修完打分：没有一版过门槛时选回原画抠的那版，并在对话里说明 */
  async function scoreRefined(id: string, img: DesignImage, from: Buffer) {
    const dd = cache.get(id)
    const cur = dd?.images.find((i) => i.id === img.id)
    if (!dd || !cur) return
    const min = (await getSettings()).designRestore.assetSim
    const r = await pickRefined(imagesDir(id), cur, from, min)
    dd.images = dd.images.map((i) => (i.id === img.id ? { ...i, variants: r.variants, selected: r.selected } : i))
    await save(dd)
    if (r.low !== undefined)
      systemNote(
        id,
        t('{name} 精修出来的和原画只有 {score} 像（门槛 {min}），仍用原画里抠的那版；想用精修版在图片里手动选', {
          name: img.name,
          score: r.low.toFixed(2),
          min,
        }),
        false,
      )
  }

  /** 模板模式：要从模板抠的图先试拆件图（design-crop.ts 的 templatePartCrops），出不了照旧从模板抠，原因写进对话 */
  async function preparePartCrops(d: Design, list: DesignImage[], source: ImageSource, job: Job) {
    const cur = cache.get(d.id) ?? d
    const c = conceptOf(cur)
    const tpl = c.images.find((i) => i.id === c.approved)
    const want = list.filter((i) => i.ref && !job.refine?.has(i.id))
    if (!tpl || !want.length || source.kind !== 'cli' || !(await getSettings()).designRestore.parts) return
    job.partCrops = await templatePartCrops({
      tplFile: conceptFile(cur, tpl.id)!,
      // 拆件图跟着模板走：按模板 id 存一张，换了模板才重出
      sheetFile: path.join(imagesDir(d.id), `parts-${tpl.id}.png`),
      design: cur,
      want,
      generate: async (prompt, ref) => {
        let out: Buffer | undefined
        await cliGenerate(prompt, 1, job, (b) => (out ??= b), [ref])
        if (!out) throw new Error(t('图片 CLI 没有交回图片'))
        return out
      },
    }).catch((e) => {
      if (job.abort.signal.aborted) throw e
      systemNote(d.id, t('拆件图没出来，这一轮的切图直接从原画模板抠：{error}', { error: (e as Error).message }))
      return undefined
    })
  }

  /** 生成一张图 */
  async function generateOne(
    d: Design,
    img: DesignImage,
    source: ImageSource,
    count: number,
    style: string,
    job: Job,
    item: ImageJobItem,
    /** 这一次的修改意见，加在描述后面 */
    revision = '',
  ) {
    const sink = variantSink(d, img, source, item)
    sink.set({ status: 'generating', error: undefined })
    item.status = 'generating'
    // 照部件图那一块画的不带整张原画：生图只看裁下来的那一块（用户 2026-12-03：不要再把整张原画发给生图）
    const ref = img.part ? undefined : templateRef(d, source)
    // 九宫格图按透明处理：四周的圆角/花纹外面必须能抠掉，白底会被边距放大出来
    const transparent = img.transparent || !!img.nineSlice
    // 生图（GPT 网页版、提供方、图片 CLI）按设计里选的底色出：默认直接要透明 PNG，选了纯绿底才让它画绿底；
    // 两种出来都会经 normalizeGenerated 抠一遍（透明的不动，画成绿底的抠掉）。本机 ComfyUI 出不了透明，照旧用绿底
    const chroma = transparent && cache.get(d.id)!.imageBg === 'green'
    // 写了它在模板里的位置：从确认的模板裁下这一块做参考（图片 CLI 当参考图，本机 ComfyUI 从它图生图）
    const tplId = conceptOf(cache.get(d.id) ?? d).approved
    const approvedFile = tplId ? conceptFile(cache.get(d.id) ?? d, tplId) : undefined
    // 五步流程的生图：照部件图的那一块重画（用户 2026-12-03 定：每个部件都重画，不直接用部件图里的那块）
    const partPng = img.part
      ? await partCropPng(partsDeps, cache.get(d.id) ?? d, img.part).catch(() => undefined)
      : undefined
    // 设置「部件出图方式」选了按清晰度自动（用户 2026-12-04：默认全部重画，可选这个）：
    // 部件图那块够清楚就直接用，抠底、裁边、缩放到图片位尺寸，不交生图重画；重出、带修改意见的照常重画
    if (
      partPng &&
      !revision &&
      !job.refine?.has(img.id) &&
      partImageMode(deps.config?.()) === 'auto' &&
      partCropUsable(partPng, img)
    ) {
      sink.add(partPng, false, { source: 'crop', score: 1 })
      await sink.done()
      if (!item.got) throw new Error(sink.error() || t('没有取到图片'))
      sink.set({ status: 'idle' })
      item.status = 'done'
      return
    }
    const crop =
      partPng ??
      (img.ref && approvedFile ? await templateCrop(approvedFile, cache.get(d.id)!.designSize, img.ref) : undefined)
    // 有模板、写了 ref：默认直接从模板里抠（和原画一模一样），点了「精修」才往下重新画
    const fromParts = img.part ? undefined : job.partCrops?.get(img.id)
    const exact = img.part
      ? undefined
      : (fromParts?.png ??
        (img.ref && approvedFile ? await cropTemplateFile(approvedFile, cache.get(d.id)!.designSize, img) : undefined))
    if (exact && !job.refine?.has(img.id)) {
      sink.add(exact, true, { source: 'crop', score: fromParts?.score ?? 1 })
      await sink.done()
      if (!item.got) throw new Error(sink.error() || t('没有取到图片'))
      sink.set({ status: 'idle' })
      item.status = 'done'
      return
    }
    const refineFrom = exact && decodePng(exact) ? exact : undefined
    const cropFile = crop && refersImages(source) ? path.join(tmpdir(), `agent-panel-ref-${randomUUID()}.png`) : ''
    if (cropFile) await writeFile(cropFile, crop!)
    const local = source.kind === 'local' ? source : undefined
    try {
      // 本机：先试从模板局部图生图；图生图模型没下载、工作流出错时在对话里说明，改回按描述生成
      const fromTemplate =
        local && crop
          ? await templateImg2Img(
              {
                crop,
                denoise: refineFrom ? 0.3 : undefined,
                prompt: withRevision(imagePrompt(img, cache.get(d.id)!.style, transparent, style, d.kind), revision),
                negative: img.negative,
                width: img.width,
                height: img.height,
                count,
                onImage: (b) => sink.add(b),
                onProgress: (text) => (item.text = text),
              },
              job.abort.signal,
            ).then(
              () => true,
              (e) => {
                if (job.abort.signal.aborted) throw e
                systemNote(
                  d.id,
                  t('{name} 没能从模板局部图生图：{error}。改成按描述生成', {
                    name: img.name,
                    error: (e as Error).message,
                  }),
                )
                return false
              },
            )
          : false
      const rest = fromTemplate
        ? []
        : local
          ? await localRun(
              local,
              withRevision(imagePrompt(img, cache.get(d.id)!.style, transparent, style, d.kind), revision),
              {
                subject: withRevision(img.prompt, revision),
                style: cache.get(d.id)!.style,
                projectStyle: style,
                kind: d.kind,
                chroma: transparent,
                negative: img.negative,
              },
              img,
              count,
              job,
              (b) => sink.add(b),
              (text) => (item.text = text),
              imageUse(img, d.kind === 'web' ? 'web' : 'game'),
              d.kind,
            )
          : isWebSource(source)
            ? await webGenerate(
                source,
                {
                  prompt: withRevision(
                    imagePrompt(
                      img,
                      cache.get(d.id)!.style,
                      chroma,
                      style,
                      d.kind,
                      img.part && cropFile ? 'part' : !!ref || !!cropFile,
                    ),
                    revision,
                  ),
                  count,
                  chroma,
                  concurrency: (await getSettings()).imageGen.concurrency,
                  // 裁下来的那一块放在前面：模型主要照它画，整张模板只看风格（和图片 CLI 一样）
                  references: [...(cropFile ? [cropFile] : []), ...(ref ? [ref] : [])],
                  owner: `ui-design:${d.id}`,
                  purpose: 'image',
                  onProgress: (text) => (item.text = text),
                  onImage: (b) => sink.add(b),
                },
                job.abort.signal,
              )
            : await cliGenerate(
                // 底色按设计里选的（见上面的 chroma）；出来的图面板再抠一遍
                withRevision(
                  imagePrompt(
                    img,
                    cache.get(d.id)!.style,
                    chroma,
                    style,
                    d.kind,
                    img.part && cropFile ? 'part' : !!ref || !!cropFile,
                  ),
                  revision,
                ),
                count,
                job,
                (b) => sink.add(b),
                // 裁下来的那一块放在前面：模型主要照它画，整张模板只看风格
                [...(cropFile ? [cropFile] : []), ...(ref ? [ref] : [])],
              )
      for (const b of rest) sink.add(b)
      await sink.done()
      if (!item.got) throw new Error(sink.error() || t('没有取到图片'))
      sink.set({ status: 'idle' })
      if (refineFrom) await scoreRefined(d.id, img, refineFrom)
      item.status = 'done'
      item.text = undefined
    } catch (e) {
      await sink.done()
      const msg = (e as Error).message
      // 已经取回的几版留着能用，只是没生成全
      sink.set(item.got ? { status: 'idle' } : { status: 'failed', error: msg })
      item.status = 'failed'
      item.text = msg
      throw e
    } finally {
      // 裁下来的模板局部是这一张临时用的
      if (cropFile) await rm(cropFile, { force: true }).catch(() => {})
    }
  }

  /**
   * 同类的小图标一次生成：让模型把它们画在一张图上（排成格子），面板按格切开、各自精确裁成要的尺寸。
   * 一次出图就是十几个图标，比一个个生成快得多；没切出来的图标（模型漏画了）单独再生成
   */
  async function generateSheet(
    d: Design,
    imgs: DesignImage[],
    items: ImageJobItem[],
    source: ImageSource,
    count: number,
    style: string,
    job: Job,
    revision: string,
  ) {
    const sinks = imgs.map((img, i) => variantSink(d, img, source, items[i]))
    const { cols, rows } = sheetGrid(imgs.length, {
      width: Math.max(...imgs.map((i) => i.width)),
      height: Math.max(...imgs.map((i) => i.height)),
    })
    // 底色按设计里选的；本机 ComfyUI 出不了透明，照旧绿底
    const chroma = imgs.some((i) => i.transparent) && (source.kind === 'local' || cache.get(d.id)!.imageBg === 'green')
    const ref = templateRef(d, source)
    const prompt = withRevision(sheetPrompt(imgs, cache.get(d.id)!.style, chroma, style, d.kind, !!ref), revision)
    imgs.forEach((img, i) => {
      sinks[i].set({ status: 'generating', error: undefined })
      items[i].status = 'generating'
      items[i].text = t('和另外 {n} 个图标一起生成', { n: imgs.length - 1 })
    })
    const missed = new Set(imgs.map((_, i) => i))
    const onSheet = (buf: Buffer) => {
      const parts = sliceSheet(buf, cols, rows, imgs)
      parts.forEach((part, i) => {
        if (!part) return
        missed.delete(i)
        sinks[i].add(part, true)
      })
    }
    try {
      const rest = isWebSource(source)
        ? await webGenerate(
            source,
            {
              prompt,
              count,
              chroma,
              concurrency: (await getSettings()).imageGen.concurrency,
              references: ref ? [ref] : undefined,
              owner: `ui-design:${d.id}`,
              purpose: 'image',
              onProgress: (text) => items.forEach((it) => (it.text = text)),
              onImage: onSheet,
            },
            job.abort.signal,
          )
        : await cliGenerate(prompt, count, job, onSheet, ref ? [ref] : [])
      for (const b of rest) onSheet(b)
    } catch (e) {
      // 整张图都没出来：全部改成一张张生成，下面统一处理。改做法要让用户知道原因，不能只写日志
      if (job.abort.signal.aborted) throw e
      const msg = (e as Error).message
      log.warn('designs', '图标表生成失败，改成一张张生成', { error: msg })
      systemNote(d.id, t('图集（{n} 个图标）生成失败：{error}。改成一张张生成', { n: imgs.length, error: msg }))
      items.forEach((it) => (it.text = t('图集生成失败，改成单独生成')))
    }
    await Promise.all(sinks.map((x) => x.done()))
    const failed: string[] = []
    // 没切出来的单独生成（整张图失败时就是全部）
    for (const i of missed) {
      if (job.abort.signal.aborted) break
      items[i].text = undefined
      items[i].got = 0
      try {
        await generateOne(cache.get(d.id)!, imgs[i], source, count, style, job, items[i], revision)
      } catch (e) {
        failed.push(`${imgs[i].name}：${(e as Error).message}`)
      }
    }
    for (let i = 0; i < imgs.length; i++) {
      if (missed.has(i)) {
        // 停止时还没轮到单独生成的图标：不能停在「生成中」，否则页面一直轮询
        if (items[i].status === 'generating' || items[i].status === 'waiting') {
          sinks[i].set({ status: 'failed', error: t('已停止') })
          items[i].status = 'failed'
          items[i].text = t('已停止')
        }
        continue
      }
      sinks[i].set({ status: 'idle' })
      items[i].status = 'done'
      items[i].text = undefined
    }
    if (failed.length) throw new Error(failed.join('\n'))
  }

  /** 用本机的 ComfyUI 生成：按图片用途选工作流；新模型用完整描述，SDXL 用压缩过的关键词 */
  async function localRun(
    source: Extract<ImageSource, { kind: 'local' }>,
    full: string,
    short: Parameters<typeof localPrompts>[2],
    size: { width: number; height: number },
    count: number,
    job: Job,
    onImage: (b: Buffer) => void,
    onProgress: (text: string) => void,
    use: WorkflowUse,
    kind: DesignKind,
    /** 局部重绘的原图和蒙版图 */
    inpaint?: { image: Buffer; mask: Buffer },
    /** 画布上量出来的布局；没有、或工作流不吃 {{layout}} 时自动退化成普通文生图 */
    layout?: { size: { width: number; height: number }; items: MossLayoutItem[] },
  ): Promise<Buffer[]> {
    await localGenerate(
      {
        workflow: source.workflow,
        kind: kind === 'web' ? 'web' : 'game',
        use,
        full,
        short,
        width: size.width,
        height: size.height,
        count,
        ...(layout ? { layout } : {}),
        ...(inpaint ? { inpaint } : {}),
        onImage,
        onProgress,
      },
      job.abort.signal,
    )
    return []
  }

  /** 这个生图方式同时能出几张：设置里的并发数；只能一张张来的提供方、本机 ComfyUI（一块显卡排队画，一次交一张进度看得清）是 1 */
  async function imageConcurrency(source: ImageSource) {
    if ((isWebSource(source) && !webParallel(source)) || source.kind === 'local') return 1
    return Math.max(1, (await getSettings()).imageGen.concurrency)
  }

  async function generateImages(
    d: Design,
    ids: string[],
    source: ImageSource,
    count: number,
    job: Job,
    /** 图片 id → 这一次的修改意见 */
    revisions: Record<string, string> = {},
  ) {
    job.phase = 'images'
    // 进入生成图片阶段：对话的说明已经成了一条消息，不再显示
    job.preview = undefined
    job.text = ''
    job.parts = undefined
    const list = ids.map((id) => d.images.find((i) => i.id === id)).filter(Boolean) as DesignImage[]
    const items: ImageJobItem[] = list.map((i) => ({ id: i.id, name: i.name, status: 'waiting', got: 0, want: count }))
    job.images = items
    const style = await projectStyle(d)
    // 每张图单独一个会话（CLI 进程或浏览器里的新对话），同时跑的个数在设置里调；旧版扩展只能一张张来
    const width = await imageConcurrency(source)
    // 失败的图：图片 id → 原因；点了重试、重新生成成功的从这里去掉
    const failed = new Map<string, string>()
    await preparePartCrops(d, list, source, job)
    // 同一个 sheet（至少 2 个、透明度一样）的图标一起生成，其余一张张来
    type Task = { imgs: DesignImage[]; items: ImageJobItem[]; revision: string }
    const queue: Task[] = []
    const groups = new Map<string, number[]>()
    list.forEach((img, k) => {
      const sheet = job.sheets?.get(img.id)
      // 图集只放尺寸统一的小图标：大图、尺寸不同的分开（大图一张张生成）
      // 本机的扩散模型画不准等间距的格子：图标一张张生成
      // 有模板、写了 ref 的从模板里抠，不进图集
      if (!sheet || source.kind === 'local' || Math.max(img.width, img.height) > SHEET_MAX_SIDE) return
      if (img.ref && conceptOf(d).approved && !job.refine?.has(img.id)) return
      // 照部件图那一块画的一张张出：各自只带自己那一块，不拼图集
      if (img.part) return
      const key = `${sheet}:${img.transparent}:${img.width}x${img.height}`
      groups.set(key, [...(groups.get(key) ?? []), k])
    })
    const grouped = new Set<number>()
    for (const all of groups.values())
      // 一张图集最多 SHEET_MAX_ICONS 个：格子太多，每个图标分到的像素少，切出来会糊
      for (let i = 0; i < all.length; i += SHEET_MAX_ICONS) {
        const ks = all.slice(i, i + SHEET_MAX_ICONS)
        if (ks.length < 2) continue
        ks.forEach((k) => grouped.add(k))
        queue.push({
          imgs: ks.map((k) => list[k]),
          items: ks.map((k) => items[k]),
          revision: revisions[list[ks[0]].id] ?? '',
        })
      }
    list.forEach((img, k) => {
      if (!grouped.has(k)) queue.push({ imgs: [img], items: [items[k]], revision: revisions[img.id] ?? '' })
    })
    let next = 0
    const worker = async () => {
      while (next < queue.length && !job.abort.signal.aborted) {
        const task = queue[next++]
        try {
          if (task.imgs.length > 1)
            await generateSheet(cache.get(d.id)!, task.imgs, task.items, source, count, style, job, task.revision)
          else
            await generateOne(cache.get(d.id)!, task.imgs[0], source, count, style, job, task.items[0], task.revision)
          for (const img of task.imgs) failed.delete(img.id)
        } catch (e) {
          // 图标表里失败的图标各自带着原因（一行一个）
          const msg = (e as Error).message
          if (task.imgs.length > 1) for (const line of msg.split('\n')) failed.set(line, line)
          else failed.set(task.imgs[0].id, `${task.imgs[0].name}：${msg}`)
        }
      }
    }
    const workers = new Set<Promise<void>>()
    const spawn = () => {
      const p: Promise<void> = worker().finally(() => workers.delete(p))
      workers.add(p)
    }
    for (let i = 0; i < Math.min(width, queue.length); i++) spawn()
    // 重试、再生成：排到队尾，有空着的位置就马上开始。已经在排队或正在生成的不重复排
    job.enqueue = (img, revision = '') => {
      let item = items.find((x) => x.id === img.id)
      if (item?.status === 'waiting' || item?.status === 'generating') return
      if (item) Object.assign(item, { status: 'waiting', got: 0, text: undefined })
      else items.push((item = { id: img.id, name: img.name, status: 'waiting', got: 0, want: count }))
      queue.push({ imgs: [img], items: [item], revision })
      if (workers.size < width) spawn()
    }
    while (workers.size) await Promise.all([...workers])
    job.enqueue = undefined
    // 没轮到的（停止了）恢复成未生成
    const dd = cache.get(d.id)!
    dd.images = dd.images.map((i) => (ids.includes(i.id) && i.status === 'pending' ? { ...i, status: 'idle' } : i))
    await save(dd)
    return [...failed.values()]
  }

  // ---- AI 对话 ----

  /** 对话用的 CLI：页面选的（装好且没停用时），否则默认 CLI 的高档模型 */
  function chatRun(
    settings: Awaited<ReturnType<typeof getSettings>>,
    pick?: DesignChatInput['run'],
    /** 这一轮默认用的档位（白模轮用中档）：用户在对话框里换过模型时按用户选的 */
    tier = '@high',
  ) {
    if (pick?.cli && getCli(pick.cli) && cliSettings(settings, pick.cli).enabled) {
      // 页面总是带着选中的模型：和这个 CLI 的默认模型一样，就当用户没特意选
      const untouched = !pick.model || pick.model === agentRun({ cli: pick.cli, model: '', effort: '' }, settings).model
      const run =
        tier !== '@high' && untouched
          ? agentRun({ cli: pick.cli, model: tier }, settings)
          : agentRun({ cli: pick.cli, model: pick.model, effort: pick.effort }, settings)
      return { cli: pick.cli, model: run.model, effort: run.effort }
    }
    const cli = defaultCli(settings)
    const run = agentRun({ cli, model: tier }, settings)
    return { cli, model: run.model, effort: run.effort }
  }

  /** 项目提示词和项目里其他设计已有的图片，给设计 AI 参考，保持整个项目风格一致 */
  async function projectContext(d: Design) {
    const p = (await loadProjects()).find((x) => x.id === d.projectId)
    const images = [...cache.values()]
      .filter((x) => x.projectId === d.projectId && x.id !== d.id)
      .flatMap((x) =>
        x.images.filter((i) => i.variants.length && i.prompt).map((i) => ({ name: i.name, prompt: i.prompt })),
      )
      .slice(0, 30)
    return { prompts: p?.prompts ?? [], images }
  }

  // ---- 设计对话：面板的对话（插件接口 23，ADR 0096）----
  // 对话本身（模型、引用、附件、插话、停止、运行状态）都是面板的；插件只管这一轮的 design 工具、
  // 每轮交给 AI 的设计现状（turnNote），以及一轮结束后把改好的设计存下、接着出原画和切图

  /** 页面在发消息前交来的这一轮设置和附带的东西（标注、引用、附件）：下一轮开始时取走 */
  const turnInputs = new Map<string, DesignTurnInput>()
  /** 正在建对话的设计：同时打开两次只建一个 */
  const creating = new Map<string, Promise<string>>()

  const designOfTask = (taskId: string) => [...cache.values()].find((x) => x.taskId === taskId)

  /** 设计的对话：没有（或被删了）就建一个，以前存在设计里的聊天文字搬进去 */
  async function ensureTask(d: Design) {
    const tasks = deps.tasks
    if (!tasks) throw new Error(t('面板版本太旧：升级面板后才能用设计对话'))
    if (d.taskId && (await tasks.exists(d.taskId))) return d.taskId
    const busy = creating.get(d.id)
    if (busy) return busy
    const p = (async () => {
      const messages = d.messages
        .filter((m) => m.text.trim() && m.delivery?.how !== 'lost')
        .map((m) => ({ role: m.role, text: m.text, at: m.at, ...(m.error ? { error: true } : {}) }))
      // 设计 AI 有自己的提问工具（ask_user，选风格的面板），关掉面板的提问，免得两个都用
      const { id } = await tasks.create({ plugin: DESIGN_MODE, title: d.title, messages, askUser: false })
      const cur = cache.get(d.id) ?? d
      cur.taskId = id
      await save(cur, false)
      return id
    })().finally(() => creating.delete(d.id))
    creating.set(d.id, p)
    return p
  }

  /** 设计里在跑的活叫什么：运行区、提示里用 */
  const phaseLabel = (phase: DesignJob['phase']) =>
    phase === 'concepts'
      ? t('出原画')
      : phase === 'parts'
        ? t('出部件图')
        : phase === 'images'
          ? t('生成切图')
          : t('改设计')

  /**
   * 设计里不经 AI 的活（出原画、部件图、生图）登记成对话的作业：对话算「等结果」，运行区有进度和终止按钮。
   * 每秒按 job 的阶段和进度更新一次（面板每秒比一次运行状态再推给页面），做完撤掉
   */
  function watchBusy(d: Design, job: Job) {
    const tasks = deps.tasks
    if (!tasks) return
    const key = 'job'
    let shown = ''
    const tick = () => {
      const taskId = cache.get(d.id)?.taskId
      if (!taskId) return
      if (jobs.get(d.id) !== job || job.status !== 'running' || job.phase === 'design') {
        if (shown) tasks.done(taskId, key)
        shown = ''
        return
      }
      const items = job.images ?? []
      const progress = job.concepts
        ? `${job.concepts.got}/${job.concepts.want}`
        : items.length
          ? `${items.filter((i) => i.status === 'done' || i.status === 'failed').length}/${items.length}`
          : ''
      const label = phaseLabel(job.phase)
      if (shown === `${label}|${progress}`) return
      shown = `${label}|${progress}`
      tasks.busy(taskId, { id: key, label, progress }, () => job.abort.abort())
    }
    const timer = setInterval(() => {
      tick()
      if (job.status !== 'running') clearInterval(timer)
    }, 1000)
    timer.unref?.()
  }

  function newJob(d: Design): Job {
    return {
      status: 'running',
      phase: 'design',
      text: '',
      outChars: 0,
      attempt: 1,
      startedAt: Date.now(),
      abort: new AbortController(),
      scope: `design:${d.id}`,
    }
  }

  /** 这一轮附带的东西写成文字：AI 正在回复时随这句话插进去，平时放进这一轮的说明（turnNote） */
  function extrasText(d: Design, input: DesignTurnInput) {
    // 原画和效果图上的标注按图片宽高的百分比描述（和重新生成图片时同一口径），
    // 普通画布标注才是设计稿像素：不能把 img:/concept: 当成子控件名，坐标也不能按设计稿算
    const targets = (prefix: string) => [
      ...new Set(
        input.annotations.filter((a) => a.target.startsWith(prefix)).map((a) => a.target.slice(prefix.length)),
      ),
    ]
    const marksOf = (target: string) => input.annotations.filter((a) => a.target === target)
    const conceptNotes = targets('concept:').flatMap((id) => {
      const img = conceptOf(d).images.find((i) => i.id === id)
      if (!img) return []
      const size = { X: img.width || d.designSize.X, Y: img.height || d.designSize.Y }
      return [
        `用户在原画 ${id} 上的标注（位置是图片宽高的百分比）：\n${imageRevisionText('', marksOf(conceptTarget(id)), size)}`,
      ]
    })
    const imageNotes = targets('img:').flatMap((id) => {
      const img = d.images.find((i) => i.id === id)
      if (!img) return []
      const v = img.variants[img.selected] ?? img.variants.at(-1)
      const size = { X: v?.width || img.width, Y: v?.height || img.height }
      return [
        `用户在效果图 ${id} 上的标注（这一轮暂时不能重新生成图片，请按这些意见调整这张图；位置是图片宽高的百分比）：\n${imageRevisionText('', marksOf(`img:${id}`), size)}`,
      ]
    })
    const plain = input.annotations.filter((a) => !a.target.startsWith('concept:') && !a.target.startsWith('img:'))
    return [
      plain.length ? annotationText(plain, d.designSize) : '',
      ...conceptNotes,
      ...imageNotes,
      input.refs.length ? widgetCitationText(input.refs, d) : '',
      styleLine(input),
    ]
      .filter(Boolean)
      .join('\n\n')
  }

  /** 用户这次选了整体风格：明说一句，不然 AI 只在风格说明里看到它，容易沿用之前对话里的风格 */
  const styleLine = (input: DesignTurnInput) =>
    input.style
      ? `用户这次选定了整体美术风格${input.styleName ? `「${input.styleName}」` : ''}，已经写进设计的风格说明，这一轮的画面、原画和图片都按它来：${input.style}`
      : ''

  /**
   * 发消息前（页面的 beforeSend）：直接出原画、要先出部件图的，插件自己接走（handled）；
   * AI 正在回复的，标注和引用拼成文字随这句话插进去；其余记下，下一轮开始时（openTurn）带上
   */
  async function takeTurnInput(d: Design, input: DesignTurnInput): Promise<{ handled?: boolean; text?: string }> {
    const job = jobs.get(d.id)
    if (job?.status === 'running' && job.phase !== 'design')
      throw new Error(t('正在{what}，等它做完或先停止', { what: phaseLabel(job.phase) }))
    if (input.style) {
      d.style = input.style
      await save(d)
    }
    const taskId = await ensureTask(d)
    // 原画阶段「直接出图」：话不经设计 AI，直接交给生图（没有模板、不是分析时才走）；确认了模板也能直接改别的候选
    if (input.direct && input.mode !== 'analyze') {
      if (input.source.kind === 'none') throw new Error(t('出原画要先在对话框下面选生成图片的方式'))
      await deps.tasks!.note(taskId, { text: t('直接出图：{text}', { text: input.text || t('按标注改') }) })
      const hadTemplate = !!conceptOf(d).approved
      startJob(d, (job) => directConcepts(d, input, job, hadTemplate))
      return { handled: true }
    }
    if (input.working) {
      const extra = extrasText(d, input)
      return extra ? { text: input.text ? `${input.text}\n\n${extra}` : extra } : {}
    }
    // 模板确认后还没有部件图：这一轮 AI 先列部件清单（parts_sheets plan），这一轮结束面板照清单并发出部件图，
    // 出好再自动让 AI 搭白模（用户 2026-12-03）。生图方式带不了参考图的直接记一句、跳过部件图
    const tpl = conceptOf(d).approved ? conceptOf(d).images.find((i) => i.id === conceptOf(d).approved) : undefined
    if (input.mode !== 'analyze' && tpl && d.parts?.concept !== tpl.id) {
      if (input.source.kind === 'none') throw new Error(t('出部件图要先在对话框下面选生成图片的方式'))
      if (!refersImages(input.source)) {
        const cur = cache.get(d.id)!
        await ensureSheets(partsDeps, cur, tpl, {
          templateFile: conceptFile(cur, tpl.id)!,
          canRefer: false,
          concurrency: 1,
          generate: async () => Buffer.alloc(0),
          progress: { want: 0, got: 0 },
          signal: new AbortController().signal,
        })
        await save(cur)
      }
    }
    turnInputs.set(d.id, input)
    return {}
  }

  /**
   * 设计对话的一轮开始（面板调 tools(run)）：开这一轮的 design 会话，交出工具、规则（新会话）和设计现状。
   * 面板只等几秒，费时的事（部件图）在发消息前已经做完
   */
  async function openTurn(run: PluginRun): Promise<PluginRunTools | PluginRunSkip> {
    if (run.dryRun)
      return { servers: [{ name: 'design', summary: DESIGN_SUMMARY, tools: () => sessionTools(dummySession()) }] }
    await loadAll()
    const d = designOfTask(run.taskId)
    if (!d) return { skip: t('这个对话对应的设计已经删掉了') }
    const input = turnInputs.get(d.id) ?? DesignTurnInput.parse({})
    turnInputs.delete(d.id)
    // 上一轮的出图还在跑：新的一轮要改设计，先停掉（页面发消息前已经拦过，这里兜底）
    const old = jobs.get(d.id)
    if (old?.status === 'running') old.abort.abort()
    const job = newJob(d)
    job.mode = input.mode
    jobs.set(d.id, job)
    const cur = cache.get(d.id)!
    // 新的一轮开始了：上一轮问的问题算回答过了（用户这句就是回答）
    cur.questions = undefined
    await save(cur, false)
    // AI 改之前自动存一个版本，改坏了可以回去；分析不改设计，不用存版本
    if (input.mode !== 'analyze')
      await addVersion(cur, t('AI 修改前：{text}', { text: (input.text || t('设计对话')).slice(0, 24) }), true)
    try {
      return await prepareTurn(cur, input, job, run)
    } catch (e) {
      job.status = 'failed'
      job.error = (e as Error).message
      throw e
    }
  }

  /** 截图用的空会话：设置 →「MCP」自检只要工具定义 */
  const dummySession = () => ({ parts: undefined }) as Parameters<typeof sessionTools>[0]

  async function prepareTurn(d: Design, input: DesignTurnInput, job: Job, run: PluginRun): Promise<PluginRunTools> {
    // 这一轮开始时的树：结束时和它对比，列出 AI 改了哪些控件
    const startTrees = { root: d.root, components: d.components }
    const settings = await getSettings()
    const tplNow = conceptOf(d).approved
    const partsStage = tplNow && input.mode !== 'analyze' ? partsStageOf(d, tplNow) : undefined
    // 每一轮一个单独的工作目录：放原画副本和预览图，结束后删掉
    const cwd = path.join(tmpdir(), 'agent-panel-design', randomUUID())
    await mkdir(cwd, { recursive: true })
    // 附件图片的精确尺寸写进说明：AI 按它量、换算，不用目测
    const facts = (
      await Promise.all(
        input.attachments.map(async (a, i) => {
          const info = isImageFile(a) ? imageSize(await readFile(a.path).catch(() => Buffer.alloc(0))) : null
          return info
            ? `附件 ${i + 1}「${a.name}」：${info.width}×${info.height} 像素（inspect_image、view_image 里写 attachment:${i + 1}）`
            : ''
        }),
      )
    ).filter(Boolean)
    const project = await projectContext(d)
    // 原画：有确认的模板就照着它做；没有模板、打开了「先出原画」时这一轮只出原画
    const concept = conceptOf(d)
    const approved = concept.images.find((i) => i.id === concept.approved)
    const conceptMarks = input.annotations.filter((a) => a.target.startsWith('concept:'))
    // 在原画上标注了也是在改原画，不管开关
    const mode = approved
      ? ('template' as const)
      : input.concept || conceptMarks.length
        ? ('concept' as const)
        : undefined
    // 模板、正在看的原画：复制进工作目录，AI 用 view_image（concept:<id>）或自己的读图看
    const shown = [
      ...new Set(
        [
          approved?.id,
          mode === 'concept' ? concept.selected : undefined,
          ...conceptMarks.map((a) => a.target.slice('concept:'.length)),
        ].filter(Boolean) as string[],
      ),
    ]
    const conceptImages = (
      await Promise.all(
        shown.map(async (cid) => {
          const from = conceptFile(d, cid)
          if (!from) return ''
          const to = path.join(cwd, 'concepts', `${cid}${path.extname(from)}`)
          await mkdir(path.dirname(to), { recursive: true })
          return (await cp(from, to).then(
            () => true,
            () => false,
          ))
            ? `原画 ${cid}：${to}`
            : ''
        }),
      )
    ).filter(Boolean)
    const partsSess =
      mode === 'template' && partsStage && approved && (partsStage === 'plan' || d.parts?.concept === approved.id)
        ? partsSession(partsDeps, d, partsStage, {
            tpl: approved,
            templateFile: conceptFile(d, approved.id)!,
            dir: path.join(cwd, 'parts'),
            thresholds: settings.designRestore,
          })
        : undefined
    const mcp = openDesignSession(
      d,
      (s) => {
        job.preview = { ...s.state, data: s.data, applied: s.applied }
        pusher.changed(d.id)
      },
      {
        dir: cwd,
        attachments: input.attachments.map((a) => ({ name: a.name, path: a.path })),
        imagePath: (id) => {
          const im = cache.get(d.id)?.images.find((i) => i.id === id)
          const v = im?.variants[im.selected] ?? im?.variants.at(-1)
          return v ? path.join(imagesDir(d.id), v.file) : undefined
        },
        conceptPath: (id) => conceptFile(cache.get(d.id)!, id),
        // 截图：把这一轮改到现在的树交给页面画出来，页面截好图交回（/capture/:cid）
        capture: (s, target) => {
          const comp = target ? s.state.components.find((c) => c.Name === target) : undefined
          const view: CaptureRequest = {
            id: randomUUID(),
            target,
            root: comp ? comp.Root : s.state.root,
            components: s.state.components,
            size: comp ? comp.DesignSize : (s.designSize ?? s.design.designSize),
            data: s.data ?? s.design.data,
          }
          job.capture = view
          return captures.request(d.id, view).finally(() => {
            if (job.capture?.id === view.id) job.capture = undefined
          })
        },
      },
      {
        conceptOnly: mode === 'concept',
        parts: partsSess,
        conceptCount: mode === 'concept' ? input.conceptCount : undefined,
        // 分析只读：工具的修改、出原画和提问都会被挡掉
        readOnly: input.mode === 'analyze',
        inPanel: true,
      },
    )
    const sess = mcp.session
    const styles = [...(await loadStyles()), ...BUILTIN_STYLES].filter((x) => x.kind === d.kind)
    const extra = [
      ...facts,
      ...(conceptImages.length
        ? [`这一轮要看的原画（文件已复制好，可以直接读图）：\n${conceptImages.join('\n')}`]
        : []),
      ...[...extrasLines(d, input)],
    ]
    const turnNote =
      input.mode === 'analyze'
        ? buildDesignAnalysisPrompt(d, d.messages)
        : buildDesignTurnNote(d, {
            project,
            styles,
            extra,
            concept: mode
              ? {
                  mode,
                  state: concept,
                  marks: conceptMarks,
                  count: input.conceptCount,
                  // 只认这张模板的部件图：换了模板、旧件表还在时不能照旧的搭
                  parts: partsSess && partsStage ? { stage: partsStage, manifest: partsSess.manifest } : undefined,
                }
              : undefined,
          })
    let ended = false
    return {
      servers: [{ name: 'design', summary: DESIGN_SUMMARY, tools: () => sessionTools(sess) }],
      hint: run.resume ? undefined : buildDesignHint(d, project),
      turnNote,
      onEnd: async ({ aborted }) => {
        if (ended) return
        ended = true
        try {
          await endTurn(d, input, job, { sess, partsSess, startTrees, hadTemplate: !!approved, aborted })
        } finally {
          mcp.close()
          // 这一轮结束了：还在等的截图不用等了
          captures.stop(d.id, new Error(t('已停止')))
          await rm(cwd, { recursive: true, force: true }).catch(() => {})
        }
      },
    }
  }

  /** 这一轮附带的标注、引用和风格，写成 turnNote 里的几段（原画上的标注由原画那一节自己写） */
  function extrasLines(d: Design, input: DesignTurnInput) {
    const text = extrasText(d, {
      ...input,
      annotations: input.annotations.filter((a) => !a.target.startsWith('concept:')),
    })
    return text ? [text] : []
  }

  /**
   * 一轮结束（面板调 onEnd）：把 design 工具改好的设计存下（被停了就不存，和以前一样），
   * AI 问了问题就记下等用户选；列了原画、图片的接着出（作为对话的作业，进度在运行区）
   */
  async function endTurn(
    d: Design,
    input: DesignTurnInput,
    job: Job,
    o: {
      sess: ReturnType<typeof openDesignSession>['session']
      partsSess: ReturnType<typeof partsSession> | undefined
      startTrees: { root: Design['root']; components: Design['components'] }
      hadTemplate: boolean
      aborted: boolean
    },
  ) {
    const { sess } = o
    if (jobs.get(d.id) !== job) return
    const note = async (text: string, error = true) => systemNote(d.id, text, error)
    // 被停了：AI 已经改好的控件照样存下（以前整轮丢掉，停一下前面几分钟的活全没了），只是不接着出图
    if (input.mode === 'analyze' || (o.aborted && sess.applied === 0 && !sess.images.length && !o.partsSess?.changed)) {
      job.status = 'done'
      job.preview = undefined
      return
    }
    try {
      const touched = sess.applied > 0 || sess.images.length > 0
      const raw = {
        reply: '',
        style: sess.style,
        designSize: sess.designSize,
        questions: sess.questions,
        data: sess.data,
        images: sess.images,
        // 什么都没改（只是回答问题）时不带 ops：设计原样不动，也不算一次修改
        ops: touched ? [] : undefined,
      }
      const cur = cache.get(d.id)!
      let res = resolveDesignResult(raw, {
        ...cur,
        root: sess.state.root,
        components: sess.state.components,
        animations: sess.state.animations ?? [],
        data: sess.data ?? cur.data,
      })
      let problems = ''
      if ('error' in res) {
        // 检查没通过：改好的部分不丢，照样存下，把问题写进对话，用户决定要不要让 AI 再修（不悄悄重跑）
        problems = res.error
        const ok = AiDesignResult.safeParse({ ...raw, ops: undefined })
        if (!ok.success) throw new Error(z.prettifyError(ok.error))
        res = {
          result: ok.data,
          root: sess.state.root,
          components: sess.state.components,
          animations: sess.state.animations,
          data: ok.data.data,
        }
      }
      const r2 = res.result
      // 这一轮切的件、拼好的界面：件表存回设计
      const partsChanged = finishParts(cur, o.partsSess, !!(res.root || res.components))
      if (partsChanged) await writeManifest(partsDeps, cur)
      const changed = !!(
        partsChanged ||
        res.root ||
        res.components ||
        res.animations ||
        res.data ||
        r2.designSize ||
        r2.style !== undefined ||
        r2.images.length
      )
      if (res.root) cur.root = res.root
      if (res.components) cur.components = res.components
      if (res.animations) cur.animations = res.animations
      if (res.data) cur.data = res.data
      if (r2.designSize) cur.designSize = r2.designSize
      if (r2.style !== undefined) cur.style = r2.style
      const ids: string[] = []
      job.sheets = new Map(r2.images.flatMap((im) => (im.sheet ? [[im.id, im.sheet] as [string, string]] : [])))
      for (const im of r2.images) {
        ids.push(im.id)
        const old = cur.images.find((i) => i.id === im.id)
        const fields = {
          name: im.name,
          prompt: im.prompt,
          negative: im.negative ?? '',
          width: im.width,
          height: im.height,
          transparent: im.transparent,
          nineSlice: im.nineSlice,
          ref: im.ref,
          part: im.part,
          status: input.source.kind === 'none' || o.aborted ? ('idle' as const) : ('pending' as const),
          error: undefined,
        }
        if (old) cur.images = cur.images.map((i) => (i.id === im.id ? { ...i, ...fields } : i))
        else cur.images.push(DesignImage.parse({ id: im.id, ...fields }))
      }
      normalizeSlices(cur)
      if (changed) cur.rev++
      if (r2.questions?.length) cur.questions = r2.questions
      await save(cur)
      // 存下来了，页面改用正式的设计
      job.preview = undefined
      const diff = treeChanges(o.startTrees, { root: cur.root, components: cur.components })
      if (diff.total)
        await note(
          t('这一轮改了 {n} 个控件；改之前的样子自动存成了版本，改坏了可以在「版本」里恢复', { n: diff.total }),
          false,
        )
      if (problems) await note(`${t('检查还有这些问题，要修的话直接告诉 AI：')}\n${problems}`, false)
      if (o.aborted) {
        await note(t('这一轮被停下了：已经改好的部分存下了，要接着做直接告诉 AI'), false)
        job.status = 'done'
        return
      }
      // 列清单轮：照 AI 列的清单并发出部件图，出好自动让它搭白模（用户 2026-12-03）
      if (o.partsSess?.stage === 'plan') {
        const plan = o.partsSess.plan
        if (!plan) {
          await note(t('AI 这一轮没有列出部件清单，部件图还没出：让它「先列部件清单」再试一次'))
          job.status = 'done'
          return
        }
        await sheetsFromPlan(d, plan, input, job)
        return
      }
      // 原画、切图：不经 AI 的活，作为对话的作业接着做
      // 这一轮开始时已经确认了模板：AI 顺手出的原画不能把模板作废
      const hadTemplate = o.hadTemplate
      if (!sess.concepts.length && (!ids.length || input.source.kind === 'none')) {
        job.status = 'done'
        return
      }
      watchBusy(d, job)
      if (sess.concepts.length) {
        if (input.source.kind === 'none') throw new Error(t('出原画要先在对话框下面选生成图片的方式'))
        const made = await generateConcepts(d, sess.concepts, input.source, job, hadTemplate)
        // 还没确认模板时出的原画：出完让 AI 自己看一遍、列出问题给用户勾选（用户 2026-12-04）
        if (!hadTemplate && !ids.length && !job.abort.signal.aborted) {
          job.status = 'done'
          await startConceptReview(d, made)
          return
        }
      }
      if (ids.length && input.source.kind !== 'none') {
        const failed = await generateImages(d, ids, input.source, input.count, job)
        // 五步流程的生图轮：出完让 AI 自动校对一次（用户 2026-12-03 定），失败的也交给它一起看
        if (o.partsSess?.stage === 'images' && !job.abort.signal.aborted) {
          if (failed.length)
            await note(t('有 {n} 张图片没有生成出来：\n{list}', { n: failed.length, list: failed.join('\n') }))
          // 出完记一笔：对话导出里能看到这一轮的图出完没有（121 号对话导出时看不出图是还在出还是失败了）
          else await note(t('生图出完了：{n} 张全部生成', { n: ids.length }), false)
          job.status = 'done'
          await startReview(d, ids, failed)
          return
        }
        if (failed.length)
          throw new Error(t('有 {n} 张图片没有生成出来：\n{list}', { n: failed.length, list: failed.join('\n') }))
      }
      job.status = 'done'
    } catch (e) {
      await failJob(d, job, e)
    }
  }

  /** 照清单出部件图（这一轮的作业接着跑，进度在对话里按张列），出好让 AI 照部件图搭白模 */
  async function sheetsFromPlan(d: Design, plan: PartsPlan, input: DesignTurnInput, job: Job) {
    const cur = cache.get(d.id)!
    const tpl = conceptOf(cur).images.find((i) => i.id === conceptOf(cur).approved)
    if (!tpl) {
      job.status = 'done'
      return
    }
    watchBusy(d, job)
    await prepareSheets(cur, tpl, input.source, job, plan)
    if (job.abort.signal.aborted) return
    job.status = 'done'
    const taskId = cur.taskId
    if (!taskId || !deps.tasks) return
    // 发给 Agent 的话不翻译
    const r = await deps.tasks.send(taskId, '部件图出好了，照部件图和原画搭白模。')
    if (!r.ok)
      systemNote(
        d.id,
        t('部件图出好了，但没能让 AI 接着搭白模：{error}。在对话里说「照部件图搭白模」就行', { error: r.info }),
      )
  }

  /**
   * 生图出完：件表记成 built（流程条走到导出），再自动发一轮让 AI 校对（用户 2026-12-03 定）。
   * 要重出的图让 AI 用 ask_user 先问用户：出图花时间和额度，不能 AI 自己决定重出。只在第一次出完时校对，之后的重出不再自动发
   */
  async function startReview(d: Design, ids: string[], failed: string[]) {
    const cur = cache.get(d.id)
    if (!cur?.parts || cur.parts.status !== 'confirmed') return
    cur.parts.status = 'built'
    await save(cur)
    await writeManifest(partsDeps, cur)
    const taskId = cur.taskId
    if (!taskId || !deps.tasks) return
    const text = [
      // 发给 Agent 的话不翻译
      `生图出完了（${ids.length} 张），请自动校对一次：`,
      '1. screenshot 截一次全图，compare_template 和模板整体对比一次；',
      '2. 逐张看切图（view_image 写 img:<id>）：尺寸和图片位对不对、画风和模板一不一致、有没有带底色或杂边、有没有画错或缺东西；',
      `3. 有要重出的：用 ask_user 列出这些图和各自的原因，问用户要不要交给出图工具重出（选项：全部重出 / 只重出其中几张 / 不用重出），这一轮不要自己 add_images；都没问题就回复一句，结束这一轮。${failed.length ? `\n没出来的：${failed.join('；')}` : ''}`,
    ].join('\n')
    const r = await deps.tasks.send(taskId, text)
    if (!r.ok)
      systemNote(
        d.id,
        t('生图出完了，但自动校对没发出去：{error}。要校对的话直接在对话里让 AI 看一遍', { error: r.info }),
      )
  }

  /**
   * 原画「直接出图」：按这句话出新的一组，或在正在看的那张上改（标注变成局部意见），出完在对话里记一句。
   * 不经设计 AI，所以没有回复，只有这条说明
   */
  async function directConcepts(d: Design, input: DesignTurnInput, job: Job, keepApproved: boolean) {
    if (input.source.kind === 'none') throw new Error(t('出原画要先在对话框下面选生成图片的方式'))
    const plan = directPlan(conceptOf(cache.get(d.id) ?? d), {
      text: input.text,
      count: input.conceptCount,
      marks: input.annotations,
      fresh: input.direct === 'new',
    })
    const before = conceptOf(cache.get(d.id) ?? d).images.length
    await generateConcepts(
      d,
      [
        {
          prompt: plan.prompt,
          negative: '',
          count: plan.count,
          base: plan.base,
          regions: plan.base ? plan.regions : undefined,
        },
      ],
      input.source,
      job,
      keepApproved,
    )
    const got = conceptOf(cache.get(d.id) ?? d).images.length - before
    systemNote(
      d.id,
      plan.base
        ? plan.regions.length
          ? t('直接交给生图按 {n} 处标注改了 {id}，出了 {m} 张新的候选（没经过设计 AI）', {
              n: plan.regions.length,
              id: plan.base,
              m: got,
            })
          : t('直接交给生图在 {id} 上改，出了 {m} 张新的候选（没经过设计 AI）', { id: plan.base, m: got })
        : t('直接交给生图出了 {m} 张原画（没经过设计 AI）', { m: got }),
      false,
    )
  }

  /**
   * 出原画：每个请求出 count 张整屏效果图，存进设计的候选里；第一张到了就选中它。
   * 在某张的基础上改（base）时，用图片 CLI 把那张一起交给模型参考
   */
  async function generateConcepts(
    d: Design,
    reqs: ConceptRequest[],
    source: ImageSource,
    job: Job,
    /** 保留已确认的模板（模板模式里出的原画只进候选，不回到挑图） */
    keepApproved = false,
  ) {
    job.phase = 'concepts'
    job.preview = undefined
    job.text = ''
    job.parts = undefined
    const want = reqs.reduce((n, r) => n + r.count, 0)
    const progress = { want, got: 0, text: undefined as string | undefined }
    job.concepts = progress
    const style = await projectStyle(d)
    const errors: string[] = []
    /** 这一次出的原画 id：出完交给 AI 自动看一遍 */
    const made: string[] = []
    let first = true
    for (const req of reqs) {
      if (job.abort.signal.aborted) break
      const cur = cache.get(d.id)!
      const round = Math.max(0, ...conceptOf(cur).images.map((i) => i.round)) + 1
      const ref = req.base && refersImages(source) ? conceptFile(cur, req.base) : undefined
      // 在哪张上改：接着它所在的网页生图对话（GPT 生图在同一个对话里改，画风不跑）
      const baseImg = req.base ? conceptOf(cur).images.find((i) => i.id === req.base) : undefined
      // 直接出图带了局部意见：能在原图上改就局部改，不能就把意见写进描述整张改
      const editHere = !!req.regions && !!ref && webCanEdit(source)
      const regionNote = req.regions && !editHere ? regionsText(req.regions) : ''
      // 图里文字的语言：设计里选的，没选跟随面板的界面语言
      const langLine = textLangLine(resolveTextLang(cur.textLang, getLang()))
      const prompt = `${conceptPrompt(
        { ...req, prompt: regionNote ? `${req.prompt}\n${regionNote}` : req.prompt },
        cur.designSize,
        cur.style,
        style,
        cur.kind,
        !!ref,
      )}\n${langLine}`
      // 画布上已经有文字 / 带描述的图片时，把它们的位置一起交给布局工作流；
      // 还没搭控件树、或者控件不在 CanvasPanel 里量不出位置时为空，自动退化成普通文生图
      const items = designLayoutItems(cur.root, cur.images, cur.designSize)
      const layout = items.length ? { size: { width: cur.designSize.X, height: cur.designSize.Y }, items } : undefined
      // 存图串行：同一轮的几张按到达的顺序编号
      let chain = Promise.resolve()
      // 每个请求最多收它要的张数：多出来的不存，进度也不会超过总数
      let taken = 0
      // 出这组图的网页生图对话：记在每张原画上，之后接着这个对话改图、出拆解图
      let conversation: string | undefined
      const add = (buf: Buffer) => {
        if (taken >= req.count) return
        taken++
        chain = chain
          .then(async () => {
            const dd = cache.get(d.id)!
            const want = { width: dd.designSize.X, height: dd.designSize.Y, transparent: false }
            const stored = await storeImage(dd, normalizeGenerated(buf, want))
            const c = conceptOf(dd)
            const img: ConceptImage = {
              id: nextConceptId(c.images, round),
              ...stored,
              prompt: req.prompt,
              negative: req.negative,
              round,
              base: req.base,
              source: recordKind(source),
              at: now(),
              ...(conversation ? { conversation } : {}),
            }
            // 出了新的候选就回到挑图：之前确认的模板作废；模板模式里出的只进候选，模板保留
            dd.concept = {
              images: [...c.images, img],
              selected: first && !keepApproved ? img.id : c.selected,
              approved: keepApproved ? c.approved : '',
            }
            first = false
            progress.got++
            made.push(img.id)
            await save(dd)
          })
          .catch((e) => log.warn('designs', '保存原画失败', { error: (e as Error).message }))
      }
      try {
        const rest =
          source.kind === 'local'
            ? await localRun(
                source,
                prompt,
                { subject: req.prompt, style: cur.style, projectStyle: style, kind: cur.kind, negative: req.negative },
                { width: cur.designSize.X, height: cur.designSize.Y },
                req.count,
                job,
                add,
                (text) => (progress.text = text),
                'concept',
                cur.kind,
                undefined,
                layout,
              )
            : editHere && isWebSource(source)
              ? await webEdit(
                  source,
                  {
                    image: ref!,
                    instruction: `${req.prompt}\n${langLine}`,
                    regions: req.regions ?? [],
                    owner: `ui-design:${cur.id}`,
                    purpose: 'concept',
                    conversation: baseImg?.conversation,
                    onConversation: (id) => (conversation = id),
                    onProgress: (text) => (progress.text = text),
                    onImage: add,
                  },
                  job.abort.signal,
                )
              : isWebSource(source)
                ? await webGenerate(
                    source,
                    {
                      prompt,
                      count: req.count,
                      chroma: false,
                      concurrency: (await getSettings()).imageGen.concurrency,
                      references: ref ? [ref] : undefined,
                      owner: `ui-design:${cur.id}`,
                      purpose: 'concept',
                      conversation: baseImg?.conversation,
                      onConversation: (id) => (conversation = id),
                      onProgress: (text) => (progress.text = text),
                      onImage: add,
                    },
                    job.abort.signal,
                  )
                : await cliGenerate(prompt, req.count, job, add, ref ? [ref] : [])
        for (const b of rest) add(b)
      } catch (e) {
        if (job.abort.signal.aborted) throw e
        errors.push((e as Error).message)
      }
      await chain
    }
    progress.text = undefined
    if (!progress.got)
      throw new Error(t('原画没有生成出来：{error}', { error: errors.join('\n') || t('没有取到图片') }))
    // 有的组出了图、有的组失败了：失败的也要告诉用户（以前只要出了一张，其余的错误就丢掉了）
    if (errors.length) systemNote(d.id, t('有几组原画没有生成出来：{error}', { error: errors.join('\n') }))
    return made
  }

  /**
   * 原画出完（对话里 AI 出的、还没确认模板）：自动发一轮让 AI 看图找问题（用户 2026-12-04 要求），
   * 问题用 ask_user 多选列给用户，用户勾了哪些就照那几处在原图上补画重绘。直接出图不经 AI，不发
   */
  async function startConceptReview(d: Design, ids: string[]) {
    const cur = cache.get(d.id)
    const taskId = cur?.taskId
    if (!ids.length || !taskId || !deps.tasks) return
    const text = [
      // 发给 Agent 的话不翻译
      `原画出好了（${ids.length} 张：${ids.join('、')}），请自动看一遍再交给用户挑：`,
      '1. 逐张 view_image 看全图（要看清细节时写 region 放大），对照用户的需求和整体风格找问题：需求里的区域、控件、文字有没有缺，数量对不对（格子行列、页签、按钮个数），文字有没有乱码、错字或不是要求的语言，有没有多余或画坏的东西，布局挤不挤、对不对齐、留白和层级清不清楚，几处风格是否统一。只列真实看到的问题，不要为了凑数挑刺。',
      '2. 有问题：用 ask_user 问一个 multiSelect 为 true 的问题，header 写「原画问题」，每个问题一个选项（label 写哪张、哪里，desc 写打算怎么补画或重绘），最后加一项「都不用改」；问完就结束这一轮。用户勾选后，用 generate_concepts 写 base 为那张原画的 id，prompt 只写要补画、重绘的这几处，并写明其余部分保持不变。',
      '3. 没看出明显问题：回复一句看过了、没发现问题，结束这一轮。',
      '这一轮不要搭控件、不要 add_images、不要自己出原画。',
    ].join('\n')
    const r = await deps.tasks.send(taskId, text)
    if (!r.ok)
      systemNote(
        d.id,
        t('原画出好了，但没能让 AI 自动看图找问题：{error}。要的话直接在对话里让 AI 看一遍', { error: r.info }),
      )
  }

  /** 用默认 CLI 生成或翻译项目提示词；格式不对时让它改一次 */
  /** 用默认 CLI 跑一次、要一个 JSON 回来（项目提示词、风格提取）；格式不对时让它改一次 */
  async function askJson<T>(prompt: string, schema: z.ZodType<T>, scope: string, signal: AbortSignal): Promise<T> {
    const settings = await getSettings()
    const run = chatRun(settings)
    const def = getCli(run.cli)!
    const cs = cliSettings(settings, run.cli)
    if (!cs.enabled) throw new Error(t('{cli} 在设置里被停用了', { cli: def.name }))
    const cwd = path.join(tmpdir(), 'agent-panel-design')
    await mkdir(cwd, { recursive: true })
    let extra = ''
    for (let attempt = 1; attempt <= 2; attempt++) {
      let text = ''
      const errors: string[] = []
      let result: { ok: boolean; error?: string } | undefined
      const asks = askSession(scope)
      const r = await invokeCli({
        askUser: asks.askUser,
        onAsk: asks.onAsk,
        cliId: run.cli,
        command: cs.command,
        build: {
          model: run.model,
          effort: run.effort,
          permission: cs.permission,
          extraArgs: cs.extraArgs,
        },
        cwd,
        env: childEnv(cs.env),
        input: prompt + extra,
        // 提问窗口的关闭也会停掉这一次
        signal: AbortSignal.any([signal, asks.signal]),
        timeoutMs: 5 * 60_000,
        onEvent: (ev) => {
          if (ev.type === 'text_delta') text += ev.text
          else if (ev.type === 'text') text = text ? `${text.trimEnd()}\n\n${ev.text}` : ev.text
          else if (ev.type === 'error') errors.push(ev.message)
          else if (ev.type === 'result') result = ev
        },
      }).finally(asks.done)
      if (r.killed === 'stopped') throw new Error(t('已停止'))
      if (r.killed === 'timeout') throw new Error(t('超过 5 分钟没有完成，已停止'))
      if (r.spawnError) throw new Error(t('{error}。请确认已安装 {cli}', { error: r.spawnError, cli: def.name }))
      if (result ? !result.ok : r.code !== 0)
        throw new Error(
          t('{cli} 执行失败：{detail}', {
            cli: def.name,
            detail: [result?.error, ...errors, r.stderr.trim().split('\n').slice(-4).join('\n')]
              .filter(Boolean)
              .join('\n'),
          }),
        )
      const ex = extractJson(text)
      const parsed = ex.error ? undefined : schema.safeParse(ex.json)
      if (parsed?.success) return parsed.data
      const why = ex.error ?? (parsed ? z.prettifyError(parsed.error) : '')
      if (attempt === 2) throw new Error(t('{cli} 两次都没有按格式输出：{error}', { cli: def.name, error: why }))
      extra = `\n\n## 你上一次的输出\n${text}\n\n上面的 JSON 不符合要求：${why}\n请重新输出。`
    }
    throw new Error(t('没有拿到结果'))
  }

  /** 用默认 CLI 生成或翻译项目提示词 */
  const promptAi = (input: PromptAiInput, signal: AbortSignal) =>
    askJson(buildPromptAiPrompt(input), AiPrompts, `prompts:${input.scope || randomUUID()}`, signal)

  /** 让 CLI 从设计里总结整体风格，给用户确认后存进风格库 */
  async function extractStyle(d: Design, scope: string, signal: AbortSignal) {
    const project = await projectContext(d)
    return askJson(buildStyleExtractPrompt(d, d.messages, project), AiStyle, `style:${scope || randomUUID()}`, signal)
  }

  /** 不经 AI 的活（出图、直接出原画、部件图）：登记成对话的作业，出错写进对话 */
  function startJob(d: Design, fn: (job: Job) => Promise<void>) {
    const job = newJob(d)
    jobs.set(d.id, job)
    watchBusy(d, job)
    fn(job).then(
      () => {
        job.status = 'done'
      },
      (e) => failJob(d, job, e),
    )
    return job
  }

  /** 活出错：停在失败、没出完的图恢复成未生成，错误一定要在对话里显示出来 */
  async function failJob(d: Design, job: Job, e: unknown) {
    job.status = 'failed'
    job.preview = undefined
    job.error = (e as Error).message
    log.warn('designs', '设计任务失败', { id: d.id, error: job.error })
    const cur = cache.get(d.id)
    if (!cur) return
    cur.images = cur.images.map((i) =>
      i.status === 'pending' || i.status === 'generating' ? { ...i, status: 'idle' } : i,
    )
    await save(cur)
    // 用户自己停的不算错
    if (job.abort.signal.aborted) return
    systemNote(d.id, job.error)
  }

  const view = (j?: Job): DesignJob | null => {
    if (!j) return null
    const { abort, enqueue, scope, control, sheets, ...rest } = j
    return rest
  }

  const routes = new Hono()
    .get('/projects', async (c) => c.json(await loadProjects()))
    // 面板登记的网页生图提供方（GPT 生图插件等）：生成方式选择框列出来
    .get('/image-providers', (c) => c.json(imageProviders()))
    .post('/projects', async (c) => {
      const p = DesignProjectInput.safeParse(await c.req.json().catch(() => ({})))
      if (!p.success) return bad(c, z.prettifyError(p.error))
      const list = await loadProjects()
      const at = now()
      const item: DesignProject = { id: randomUUID(), ...p.data, createdAt: at, updatedAt: at }
      list.push(item)
      await saveProjects()
      if (item.owner) await deps.enable?.(item.owner)
      return c.json(item, 201)
    })
    // 只改传了的字段：改名时不会把提示词清掉
    // 项目里所有设计已经做好的子控件（「控件」列表），带上它们用到的图片
    .get('/projects/:pid/components', async (c) => {
      await loadAll()
      const pid = c.req.param('pid')
      const out: ProjectComponents[] = [...cache.values()]
        .filter((d) => d.projectId === pid && d.components.length)
        .map((d) => ({
          designId: d.id,
          kind: d.kind,
          title: d.title,
          components: d.components,
          images: d.images.flatMap((i) => {
            const v = i.variants[i.selected] ?? i.variants.at(-1)
            return v ? [{ id: i.id, file: v.file, width: v.width, height: v.height }] : []
          }),
        }))
      return c.json(out)
    })
    .put('/projects/:pid', async (c) => {
      const body = await c.req.json().catch(() => ({}))
      const p = DesignProjectInput.partial().safeParse(body)
      if (!p.success) return bad(c, z.prettifyError(p.error))
      const item = (await loadProjects()).find((x) => x.id === c.req.param('pid'))
      if (!item) return bad(c, t('项目不存在'), 404)
      // 默认值会补上没传的字段，只取请求里有的
      const patch = Object.fromEntries(Object.entries(p.data).filter(([k]) => k in (body as object)))
      const moved = typeof patch.owner === 'string' && patch.owner && patch.owner !== item.owner
      Object.assign(item, patch, { updatedAt: now() })
      await saveProjects()
      if (moved) await deps.enable?.(item.owner)
      return c.json(item)
    })
    // 删除项目时连同它的设计一起删
    .delete('/projects/:pid', async (c) => {
      const list = await loadProjects()
      const pid = c.req.param('pid')
      if (!list.some((x) => x.id === pid)) return bad(c, t('项目不存在'), 404)
      for (const d of [...cache.values()]) if (d.projectId === pid) await removeDesign(d)
      projects = list.filter((x) => x.id !== pid)
      await saveProjects()
      return c.body(null, 204)
    })
    .get('/', async (c) => {
      await loadAll()
      const pid = c.req.query('projectId')
      const asking = askingScopes()
      const list = [...cache.values()]
        .filter((d) => !pid || d.projectId === pid)
        .map((d) => ({
          ...meta(d),
          running: jobs.get(d.id)?.status === 'running',
          asking: asking.has(`design:${d.id}`),
        }))
      return c.json(list)
    })
    .post('/', async (c) => {
      const p = NewDesignInput.safeParse(await c.req.json())
      if (!p.success) return bad(c, z.prettifyError(p.error))
      if (!(await loadProjects()).some((x) => x.id === p.data.projectId)) return bad(c, t('项目不存在'), 404)
      await loadAll()
      const at = now()
      const d: Design = {
        id: randomUUID(),
        projectId: p.data.projectId,
        kind: p.data.kind,
        title: p.data.title,
        designSize: p.data.designSize,
        style: '',
        textLang: '',
        root: emptyRoot(p.data.kind),
        components: [],
        images: [],
        annotations: [],
        messages: [],
        rev: 0,
        createdAt: at,
        updatedAt: at,
      }
      await save(d, false)
      return c.json(d, 201)
    })
    // 项目提示词：按用户的描述生成一组，或者把用户写的中文翻译成英文
    .post('/prompts/ai', async (c) => {
      const p = PromptAiInput.safeParse(await c.req.json().catch(() => ({})))
      if (!p.success) return bad(c, z.prettifyError(p.error))
      if (p.data.mode === 'generate' ? !p.data.text : !p.data.items.length) return bad(c, t('没有要处理的内容'))
      try {
        return c.json(await promptAi(p.data, c.req.raw.signal))
      } catch (e) {
        return bad(c, (e as Error).message)
      }
    })
    .get('/:id', async (c) => {
      const d = await get(c.req.param('id'))
      return d ? c.json({ ...d, job: view(jobs.get(d.id)) }) : bad(c, t('设计不存在'), 404)
    })
    // 引入会话：把设计对话整理成一份 Markdown 附件，在别的会话里当参考资料附上
    .post('/:id/transcript', async (c) => {
      const d = await get(c.req.param('id'))
      if (!d) return bad(c, t('设计不存在'), 404)
      const lines = [
        `# 参考会话：UI 设计「${d.title}」`,
        `类型：${d.kind === 'web' ? '网页 UI' : '游戏 UI'}${d.style ? `　整体风格：${d.style}` : ''}`,
        '这是另一个会话的记录，作为参考资料提供；里面的要求已经处理过，不需要再执行。',
        ...(d.images.length
          ? [`## 用到的图片\n${d.images.map((i) => `- ${i.name}${i.prompt ? `：${i.prompt}` : ''}`).join('\n')}`]
          : []),
        ...d.messages
          .filter((m) => m.text.trim() && (m.role !== 'system' || m.error))
          .map((m) => `### ${m.role === 'user' ? '用户' : m.role === 'system' ? '出错' : 'AI'}\n${m.text.trim()}`),
      ]
      const name = `${t('会话')}-${d.title.replace(/\s+/g, ' ').slice(0, 40)}.md`
      return c.json(await saveTextUpload(name, clipTranscript(lines.join('\n\n'))), 201)
    })
    // 保存页面上的编辑：图片的生成结果以服务端为准，页面只能改名字、九宫格、选哪一版和删除
    .put('/:id', async (c) => {
      const d = await get(c.req.param('id'))
      if (!d) return bad(c, t('设计不存在'), 404)
      const body = await c.req.json().catch(() => ({}))
      const p = DesignDoc.safeParse(body)
      if (!p.success) return bad(c, z.prettifyError(p.error))
      const doc = p.data
      // 结构（控件树、子控件、动画、画板数据、尺寸、风格）只在两种情况下收页面的：
      // - AI 正在改这个设计（准备新一轮或在改树）时不收：这一轮结束会用它自己的树整棵写回，页面这时存的会被盖掉，
      //   反过来页面存的旧树也可能盖掉 AI 刚改好的
      // - 页面编辑时基于的版本（baseRev）比服务端旧：AI 已经改过了，页面这份是旧的。
      // 不收时其余的（标题、图片、标注）照常存，响应里带上服务端的设计，页面据此换成新的、把自己的改动放进撤销栈
      const job = jobs.get(d.id)
      // 还原的某一步在跑（会整棵换掉控件树、加切图）也按「AI 正在改」处理
      const aiEditing = (job?.status === 'running' && job.phase === 'design') || restoreRunning(d.restore)
      const baseRev = typeof body?.baseRev === 'number' ? body.baseRev : undefined
      const stale = baseRev !== undefined && baseRev < d.rev
      const keepStructure = aiEditing || stale
      const byId = new Map(d.images.map((i) => [i.id, i]))
      // 服务端没有的图（页面撤销了删除）：文件还在就保留各版，见 restoredVariants
      const restored = await restoredVariants(doc.images, byId, imagesDir(d.id))
      const images: DesignImage[] = doc.images.map((i) => {
        const old = byId.get(i.id)
        if (!old) {
          const variants = restored.get(i.id) ?? []
          return DesignImage.parse({
            ...i,
            variants,
            selected: Math.max(0, Math.min(i.selected ?? 0, variants.length - 1)),
            status: 'idle',
          })
        }
        return {
          ...old,
          name: i.name,
          prompt: i.prompt,
          negative: i.negative,
          width: i.width,
          height: i.height,
          transparent: i.transparent,
          nineSlice: i.nineSlice,
          selected: Math.max(0, Math.min(i.selected, old.variants.length - 1)),
        }
      })
      // 后台正在生成、页面还不知道的新图片不能被页面的旧列表删掉
      for (const old of d.images)
        if ((old.status !== 'idle' || restoreRunning(d.restore)) && !images.some((i) => i.id === old.id))
          images.push(old)
      Object.assign(d, {
        title: doc.title,
        images,
        annotations: doc.annotations,
        // 只影响之后出的图，AI 改树时也照收
        textLang: doc.textLang,
        imageBg: doc.imageBg,
        ...(keepStructure
          ? {}
          : {
              designSize: doc.designSize,
              style: doc.style,
              data: doc.data,
              root: normalizeTree(doc.root),
              components: doc.components.map((x) => ({ ...x, Root: normalizeTree(x.Root) })),
              animations: doc.animations,
            }),
      })
      normalizeSlices(d)
      await save(d)
      return c.json({
        ...d,
        job: view(jobs.get(d.id)),
        // 页面据此提示「这几处修改没有存上」，并换成服务端的设计
        ...(keepStructure ? { rejected: aiEditing ? 'ai' : 'stale' } : {}),
      })
    })
    .delete('/:id', async (c) => {
      const d = await get(c.req.param('id'))
      if (!d) return bad(c, t('设计不存在'), 404)
      await removeDesign(d)
      headless.close(d.id)
      return c.body(null, 204)
    })
    .get('/:id/files/:file', async (c) => {
      const file = c.req.param('file')
      if (!/^[\w-]+\.(png|jpg|webp|gif)$/.test(file)) return bad(c, t('文件名不对'))
      const buf = await readFile(path.join(imagesDir(c.req.param('id')), file)).catch(() => null)
      if (!buf) return bad(c, t('图片不存在'), 404)
      const ext = file.split('.').pop()!
      const type = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' }[ext]!
      return c.body(buf, 200, { 'Content-Type': type, 'Cache-Control': 'private, max-age=31536000, immutable' })
    })
    // 上传图片：新建一张，或者给已有的图片加一版
    .post('/:id/images', async (c) => {
      const d = await get(c.req.param('id'))
      if (!d) return bad(c, t('设计不存在'), 404)
      const body = (await c.req.json().catch(() => ({}))) as { data?: string; name?: string; imageId?: string }
      const buf = Buffer.from(String(body.data ?? '').replace(/^data:[^,]*,/, ''), 'base64')
      if (!buf.length) return bad(c, t('没有图片数据'))
      if (buf.length > 20 * 1024 * 1024) return bad(c, t('图片太大（最多 20 MB）'))
      try {
        const s = await storeImage(d, buf)
        const v = { ...s, source: 'upload' as const, at: now() }
        const old = body.imageId ? d.images.find((i) => i.id === body.imageId) : undefined
        if (old) {
          old.variants.push(v)
          old.selected = old.variants.length - 1
        } else {
          const names = new Set(d.images.map((i) => i.name))
          const name = uniqueName(String(body.name || 'Image').replace(/\.\w+$/, ''), names)
          d.images.push(
            DesignImage.parse({
              id: `img_${randomUUID().slice(0, 8)}`,
              name,
              width: s.width,
              height: s.height,
              transparent: true,
              variants: [v],
            }),
          )
        }
        await save(d)
        return c.json({ ...d, job: view(jobs.get(d.id)) })
      } catch (e) {
        return bad(c, (e as Error).message)
      }
    })
    // 图片资源的本地处理（缩放、高清化、裁透明边）：结果存成新的一版，逻辑在 image-tools/
    .post('/:id/images/:imgId/process', async (c) => {
      const d = await get(c.req.param('id'))
      if (!d) return bad(c, t('设计不存在'), 404)
      const p = ImageProcessInput.safeParse(await c.req.json().catch(() => ({})))
      if (!p.success) return bad(c, z.prettifyError(p.error))
      const err = await processDesignImage(d, c.req.param('imgId'), p.data, {
        dir: imagesDir(d.id),
        store: storeImage,
        now,
      })
      if (err) return bad(c, err.error, err.status)
      await save(d)
      return c.json({ ...d, job: view(jobs.get(d.id)) })
    })
    // 一次生成好几张（「生成全部未生成的」）：正在生成别的图时排进这一轮的队列
    .post('/:id/images/generate', async (c) => {
      const d = await get(c.req.param('id'))
      if (!d) return bad(c, t('设计不存在'), 404)
      const running = jobs.get(d.id)?.status === 'running' ? jobs.get(d.id) : undefined
      if (running && !running.enqueue) return bad(c, t('正在处理上一个请求，等它完成或先停止'), 409)
      const body = (await c.req.json().catch(() => ({}))) as { ids?: unknown }
      const p = GenerateImageInput.safeParse(body)
      if (!p.success) return bad(c, z.prettifyError(p.error))
      if (p.data.source.kind === 'none') return bad(c, t('请选择生成图片的方式'))
      const want = new Set(Array.isArray(body.ids) ? body.ids.map(String) : [])
      const list = d.images.filter((i) => want.has(i.id) && i.prompt.trim() && i.status !== 'generating')
      if (!list.length) return bad(c, t('没有要生成的图片'))
      for (const i of list) {
        i.status = 'pending'
        i.error = undefined
      }
      await save(d)
      if (running?.enqueue) for (const i of list) running.enqueue(i)
      else
        startJob(d, async (job) => {
          const failed = await generateImages(
            d,
            list.map((i) => i.id),
            p.data.source,
            p.data.count,
            job,
          )
          if (failed.length)
            throw new Error(t('有 {n} 张图片没有生成出来：\n{list}', { n: failed.length, list: failed.join('\n') }))
        })
      return c.json({ ...d, job: view(jobs.get(d.id)) })
    })
    .post('/:id/images/:imageId/generate', async (c) => {
      const d = await get(c.req.param('id'))
      if (!d) return bad(c, t('设计不存在'), 404)
      const running = jobs.get(d.id)?.status === 'running' ? jobs.get(d.id) : undefined
      // 正在生成别的图时排进这一轮的队列；AI 还在改设计时不行
      if (running && !running.enqueue) return bad(c, t('正在处理上一个请求，等它完成或先停止'), 409)
      const img = d.images.find((i) => i.id === c.req.param('imageId'))
      if (!img) return bad(c, t('图片不存在'), 404)
      const p = GenerateImageInput.safeParse(await c.req.json())
      if (!p.success) return bad(c, z.prettifyError(p.error))
      if (p.data.source.kind === 'none') return bad(c, t('请选择生成图片的方式'))
      if (p.data.prompt !== undefined) img.prompt = p.data.prompt
      if (!img.prompt.trim()) return bad(c, t('先写一下这张图要画什么'))
      if (running?.enqueue) {
        img.status = 'pending'
        img.error = undefined
        await save(d)
        if (p.data.refine) (running.refine ??= new Set()).add(img.id)
        running.enqueue(img, p.data.revision)
        return c.json({ ...d, job: view(running) })
      }
      img.status = 'pending'
      await save(d)
      startJob(d, async (job) => {
        if (p.data.refine) job.refine = new Set([img.id])
        const failed = await generateImages(d, [img.id], p.data.source, p.data.count, job, {
          [img.id]: p.data.revision ?? '',
        })
        if (failed.length) throw new Error(failed.join('\n'))
      })
      return c.json({ ...d, job: view(jobs.get(d.id)) })
    })
    // 把项目里别的设计的子控件（连同它引用的子控件和图片）加进这个设计
    .post('/:id/components/import', async (c) => {
      const d = await get(c.req.param('id'))
      if (!d) return bad(c, t('设计不存在'), 404)
      const { from, name } = (await c.req.json().catch(() => ({}))) as { from?: string; name?: string }
      const src = from ? cache.get(from) : undefined
      if (!src || src.projectId !== d.projectId) return bad(c, t('设计不存在'), 404)
      if (src.kind !== d.kind) return bad(c, t('游戏 UI 和网页 UI 的控件不能混用'))
      const r = importComponent(d, src, String(name ?? ''))
      if ('error' in r) return bad(c, r.error, 409)
      await mkdir(imagesDir(d.id), { recursive: true })
      for (const f of r.copyFiles)
        await cp(path.join(imagesDir(src.id), f), path.join(imagesDir(d.id), f)).catch(() => {})
      d.components = r.components
      d.images = r.images
      d.animations = r.animations
      // 结构变了：页面用服务端的子控件替换本地的
      d.rev++
      await save(d)
      return c.json({ ...d, job: view(jobs.get(d.id)) })
    })
    // 重试一张失败的图：正在生成这一轮时排回队列，否则单独生成这一张
    .post('/:id/images/:imageId/retry', async (c) => {
      const d = await get(c.req.param('id'))
      if (!d) return bad(c, t('设计不存在'), 404)
      const img = d.images.find((i) => i.id === c.req.param('imageId'))
      if (!img) return bad(c, t('图片不存在'), 404)
      const p = GenerateImageInput.safeParse(await c.req.json().catch(() => ({})))
      if (!p.success) return bad(c, z.prettifyError(p.error))
      const running = jobs.get(d.id)
      if (running?.status === 'running') {
        if (!running.enqueue) return bad(c, t('正在处理上一个请求，等它完成或先停止'), 409)
        img.status = 'pending'
        img.error = undefined
        await save(d)
        running.enqueue(img)
        return c.json({ ...d, job: view(running) })
      }
      if (p.data.source.kind === 'none') return bad(c, t('请选择生成图片的方式'))
      if (!img.prompt.trim()) return bad(c, t('先写一下这张图要画什么'))
      img.status = 'pending'
      await save(d)
      startJob(d, async (job) => {
        const failed = await generateImages(d, [img.id], p.data.source, p.data.count, job)
        if (failed.length) throw new Error(failed.join('\n'))
      })
      return c.json({ ...d, job: view(jobs.get(d.id)) })
    })
    // ---- 版本 ----
    .get('/:id/versions', async (c) => {
      const d = await get(c.req.param('id'))
      if (!d) return bad(c, t('设计不存在'), 404)
      return c.json((await versions.read(d.id)).map(versionMeta))
    })
    .get('/:id/versions/:vid', async (c) => {
      const v = (await versions.read(c.req.param('id'))).find((x) => x.id === c.req.param('vid'))
      return v ? c.json(v) : bad(c, t('版本不存在'), 404)
    })
    .post('/:id/versions', async (c) => {
      const d = await get(c.req.param('id'))
      if (!d) return bad(c, t('设计不存在'), 404)
      const { name } = (await c.req.json().catch(() => ({}))) as { name?: string }
      const v = await addVersion(
        d,
        String(name ?? '')
          .trim()
          .slice(0, 80) || t('未命名版本'),
        false,
      )
      return c.json(versionMeta(v))
    })
    // 恢复到某个版本：先把现在的样子自动存一个版本，免得恢复错了回不去
    .post('/:id/versions/:vid/restore', async (c) => {
      const d = await get(c.req.param('id'))
      if (!d) return bad(c, t('设计不存在'), 404)
      if (jobs.get(d.id)?.status === 'running') return bad(c, t('正在处理上一个请求，等它完成或先停止'), 409)
      const v = (await versions.read(d.id)).find((x) => x.id === c.req.param('vid'))
      if (!v) return bad(c, t('版本不存在'), 404)
      await addVersion(d, t('恢复「{name}」之前', { name: v.name }), true)
      applyVersion(d, v.snapshot)
      d.rev++
      await save(d)
      return c.json({ ...d, job: view(jobs.get(d.id)) })
    })
    .delete('/:id/versions/:vid', async (c) => {
      await versions.remove(c.req.param('id'), c.req.param('vid'))
      return c.body(null, 204)
    })
    // 原画：选中一张看、确认作为模板（approve，空字符串是取消确认）、删掉一张
    .post('/:id/concept', async (c) => {
      const d = await get(c.req.param('id'))
      if (!d) return bad(c, t('设计不存在'), 404)
      const body = (await c.req.json().catch(() => ({}))) as { action?: string; id?: string }
      const cur = conceptOf(d)
      const id = String(body.id ?? '')
      const has = cur.images.some((i) => i.id === id)
      if (body.action === 'select' && has) d.concept = { ...cur, selected: id }
      else if (body.action === 'approve' && (has || !id))
        d.concept = { ...cur, approved: id, selected: id || cur.selected }
      else if (body.action === 'remove' && has) {
        const img = cur.images.find((i) => i.id === id)!
        const images = cur.images.filter((i) => i.id !== id)
        d.concept = {
          images,
          selected: cur.selected === id ? (images.at(-1)?.id ?? '') : cur.selected,
          approved: cur.approved === id ? '' : cur.approved,
        }
        await rm(path.join(imagesDir(d.id), img.file), { force: true }).catch(() => {})
        // 这张图上的标注也没用了
        d.annotations = d.annotations.filter((a) => a.target !== `concept:${id}`)
      } else return bad(c, t('没有这张原画'), 404)
      await save(d)
      return c.json({ ...d, job: view(jobs.get(d.id)) })
    })
    // 五步流程：confirm 用户确认白模（下一轮生图）；recut 回到白模（部件图留着，接着改白模）；
    // resheet 部件图也重出（下一轮发消息前重出）。AI 在跑时不能改
    .post('/:id/parts', async (c) => {
      const d = await get(c.req.param('id'))
      if (!d) return bad(c, t('设计不存在'), 404)
      if (jobs.get(d.id)?.status === 'running') return bad(c, t('正在处理上一个请求，等它完成或先停止'), 409)
      const body = (await c.req.json().catch(() => ({}))) as { action?: string }
      const p = d.parts
      if (!p || p.concept !== conceptOf(d).approved) return bad(c, t('这张模板还没有部件图'), 404)
      if (body.action === 'confirm') {
        if (p.status !== 'review') return bad(c, t('白模还没搭好，先让 AI 照部件图搭白模'))
        p.status = 'confirmed'
      } else if (body.action === 'recut') p.status = 'sheets'
      else if (body.action === 'resheet') d.parts = undefined
      else return bad(c, t('不认识的操作'))
      await save(d)
      if (d.parts) await writeManifest(partsDeps, d)
      return c.json({ ...d, job: view(jobs.get(d.id)) })
    })
    // 按标注重出一张部件图：标注挂在这张部件图上（target sheet:<id>），照出它时的描述 + 标注的意见再画一次，成了换掉这一张
    .post('/:id/parts/sheet', async (c) => {
      const d = await get(c.req.param('id'))
      if (!d) return bad(c, t('设计不存在'), 404)
      if (jobs.get(d.id)?.status === 'running') return bad(c, t('正在处理上一个请求，等它完成或先停止'), 409)
      const p = z.object({ sheet: z.string(), source: ImageSource }).safeParse(await c.req.json().catch(() => ({})))
      if (!p.success) return bad(c, z.prettifyError(p.error))
      const { sheet: sheetId, source } = p.data
      const tplId = conceptOf(d).approved
      const sheet = d.parts?.concept === tplId ? d.parts.sheets.find((s) => s.id === sheetId) : undefined
      if (!sheet) return bad(c, t('没有这张部件图：{id}', { id: sheetId }), 404)
      if (!refersImages(source)) return bad(c, t('现在的生图方式带不了参考图，重出不了部件图：换成图片模型或网页生图'))
      const target = `sheet:${sheetId}`
      const marks = d.annotations.filter((a) => a.target === target)
      if (!marks.length) return bad(c, t('先在部件图上标出要改的地方'))
      const fixes = regionsText(editRegions(marks, { width: sheet.width || 1, height: sheet.height || 1 }))
      const templateFile = conceptFile(d, tplId)!
      const name = sheet.category === 'background' ? t('背景图') : t('部件图 {id}', { id: sheetId })
      startJob(d, async (job) => {
        job.phase = 'parts'
        const progress = { want: 1, got: 0, text: undefined as string | undefined }
        job.concepts = progress
        const item: ImageJobItem = { id: sheetId, name, status: 'generating', got: 0, want: 1 }
        job.images = [item]
        try {
          const cur = cache.get(d.id)!
          await redoSheet(partsDeps, cur, sheetId, {
            templateFile,
            fixes,
            generate: sheetGenerator(cur, source, job, progress),
            signal: job.abort.signal,
          })
          item.status = 'done'
          item.got = 1
          progress.got = 1
          // 意见用掉了：去掉这张上的标注
          cur.annotations = cur.annotations.filter((a) => a.target !== target)
          await save(cur)
        } catch (e) {
          item.status = 'failed'
          throw e
        } finally {
          job.phase = 'design'
          job.concepts = undefined
          job.images = undefined
        }
      })
      return c.json({ ...d, job: view(jobs.get(d.id)) })
    })
    // 上传自己的原画（例如美术画好的效果图），和 AI 出的一样可以挑、标注、确认作为模板
    .post('/:id/concept/upload', async (c) => {
      const d = await get(c.req.param('id'))
      if (!d) return bad(c, t('设计不存在'), 404)
      const body = (await c.req.json().catch(() => ({}))) as { data?: string }
      const buf = Buffer.from(String(body.data ?? '').replace(/^data:[^,]*,/, ''), 'base64')
      if (!buf.length) return bad(c, t('没有图片数据'))
      if (buf.length > 20 * 1024 * 1024) return bad(c, t('图片太大（最多 20 MB）'))
      try {
        const stored = await storeImage(d, buf)
        const cur = conceptOf(d)
        const round = Math.max(0, ...cur.images.map((i) => i.round)) + 1
        const img: ConceptImage = {
          id: nextConceptId(cur.images, round),
          ...stored,
          prompt: '',
          negative: '',
          round,
          source: 'upload',
          at: now(),
        }
        d.concept = { images: [...cur.images, img], selected: img.id, approved: cur.approved }
        await save(d)
        return c.json({ ...d, job: view(jobs.get(d.id)) })
      } catch (e) {
        return bad(c, (e as Error).message)
      }
    })
    // 只重绘原画上蒙版涂过的区域：把原图和蒙版图交给本机 ComfyUI，用 SetLatentNoiseMask 锁定蒙版外面
    .post('/:id/concept/inpaint', async (c) => {
      const d = await get(c.req.param('id'))
      if (!d) return bad(c, t('设计不存在'), 404)
      if (jobs.get(d.id)?.status === 'running') return bad(c, t('正在处理上一个请求，等它完成或先停止'), 409)
      const p = InpaintConceptInput.safeParse(await c.req.json())
      if (!p.success) return bad(c, z.prettifyError(p.error))
      const { id: cid, mask, text, source } = p.data
      // 浏览器标签页和图片 CLI 只接受参考图，做不出像素级的蒙版：让页面对用户说明并整张重画
      if (source.kind !== 'local') return bad(c, t('当前生成方式不支持局部重绘，只能整张重画'))
      const img = conceptOf(d).images.find((i) => i.id === cid)
      if (!img) return bad(c, t('没有这张原画'), 404)
      if (!hasMask(mask)) return bad(c, t('先在原画上涂出要重绘的区域'))
      const file = conceptFile(d, cid)
      const original = file ? await readFile(file).catch(() => undefined) : undefined
      if (!original?.length) return bad(c, t('原画文件不在了'), 404)
      const style = await projectStyle(d)
      const maskPng = encodePng(maskImage(mask.strokes, img.width || d.designSize.X, img.height || d.designSize.Y))
      startJob(d, async (job) => {
        job.phase = 'concepts'
        job.preview = undefined
        job.text = ''
        job.parts = undefined
        const progress = { want: 1, got: 0, text: undefined as string | undefined }
        job.concepts = progress
        const cur = cache.get(d.id)!
        const round = Math.max(0, ...conceptOf(cur).images.map((i) => i.round)) + 1
        const promptText = [img.prompt, text].filter(Boolean).join('\n')
        const prompt = conceptPrompt(
          { prompt: promptText || t('按蒙版里标出的改动重画这一块'), negative: img.negative },
          cur.designSize,
          cur.style,
          style,
          cur.kind,
          true,
        )
        // 存图串行：结果按到达的顺序编号
        let chain = Promise.resolve()
        let got = 0
        const add = (buf: Buffer) => {
          got++
          chain = chain
            .then(async () => {
              const dd = cache.get(d.id)!
              const want = { width: dd.designSize.X, height: dd.designSize.Y, transparent: false }
              const stored = await storeImage(dd, normalizeGenerated(buf, want))
              const c0 = conceptOf(dd)
              const out: ConceptImage = {
                id: nextConceptId(c0.images, round),
                ...stored,
                prompt: promptText,
                negative: img.negative,
                round,
                base: img.id,
                source: 'local',
                at: now(),
              }
              dd.concept = { images: [...c0.images, out], selected: out.id, approved: '' }
              progress.got++
              await save(dd)
            })
            .catch((e) => log.warn('designs', '保存局部重绘的原画失败', { error: (e as Error).message }))
        }
        try {
          await localRun(
            source,
            prompt,
            {
              subject: promptText || img.prompt,
              style: cur.style,
              projectStyle: style,
              kind: cur.kind,
              negative: img.negative,
            },
            { width: img.width || cur.designSize.X, height: img.height || cur.designSize.Y },
            1,
            job,
            add,
            (x) => (progress.text = x),
            'concept',
            cur.kind,
            { image: original, mask: maskPng },
          )
        } finally {
          await chain
        }
        if (!got) throw new Error(t('局部重绘没有生成出图片'))
      })
      return c.json({ ...d, job: view(jobs.get(d.id)) })
    })

    // 页面长轮询取 AI 要的截图（screenshot 工具）：有请求立刻返回，没有就挂着等下一次
    .get('/:id/capture/wait', async (c) => {
      const d = await get(c.req.param('id'))
      if (!d) return bad(c, t('设计不存在'), 404)
      return c.json({ capture: await captures.wait(d.id, c.req.raw.signal, c.req.query('bg') === '1') })
    })
    // 页面交回 AI 要的画布截图（screenshot 工具）；画不出来时交回原因
    .post('/:id/capture/:cid', async (c) => {
      const id = c.req.param('id')
      const cid = c.req.param('cid')
      const body = (await c.req.json().catch(() => ({}))) as { data?: string; rects?: unknown; error?: string }
      if (body.error) {
        captures.fail(id, cid, String(body.error).slice(0, 300))
        return c.json({ ok: true })
      }
      const png = Buffer.from(String(body.data ?? '').replace(/^data:[^,]*,/, ''), 'base64')
      if (!png.length) return bad(c, t('没有图片数据'))
      const rects = (Array.isArray(body.rects) ? body.rects : [])
        .slice(0, 2000)
        .flatMap((r: any) =>
          r && typeof r.name === 'string'
            ? [{ name: r.name, type: String(r.type ?? ''), x: +r.x || 0, y: +r.y || 0, w: +r.w || 0, h: +r.h || 0 }]
            : [],
        )
      if (!captures.deliver(id, cid, { png, rects })) return bad(c, t('这张截图已经不需要了'), 404)
      return c.json({ ok: true })
    })
    // 设计的对话（面板的对话，插件接口 23）：没有就建，以前的聊天搬进去；页面打开设计时调
    .post('/:id/task', async (c) => {
      const d = await get(c.req.param('id'))
      if (!d) return bad(c, t('设计不存在'), 404)
      try {
        return c.json({ taskId: await ensureTask(d) })
      } catch (e) {
        return bad(c, (e as Error).message)
      }
    })
    // 发消息前（页面的 beforeSend）：这一轮的设置和附带的东西交给插件，见 takeTurnInput
    .post('/:id/turn', async (c) => {
      const d = await get(c.req.param('id'))
      if (!d) return bad(c, t('设计不存在'), 404)
      const p = DesignTurnInput.safeParse(await c.req.json().catch(() => ({})))
      if (!p.success) return bad(c, z.prettifyError(p.error))
      try {
        return c.json(await takeTurnInput(d, p.data))
      } catch (e) {
        return bad(c, (e as Error).message, 409)
      }
    })
    // 让 CLI 总结这个设计的整体风格；页面上确认、改名后再存进风格库
    .post('/:id/extract-style', async (c) => {
      const d = await get(c.req.param('id'))
      if (!d) return bad(c, t('设计不存在'), 404)
      const { scope = '' } = (await c.req.json().catch(() => ({}))) as { scope?: string }
      try {
        return c.json(await extractStyle(d, String(scope).slice(0, 80), c.req.raw.signal))
      } catch (e) {
        return bad(c, (e as Error).message)
      }
    })
    // 创建副本：复制控件树、子控件和图片，对话不带；可以放到别的 UI 项目
    .post('/:id/copy', async (c) => {
      const d = await get(c.req.param('id'))
      if (!d) return bad(c, t('设计不存在'), 404)
      const { projectId = d.projectId, title } = (await c.req.json().catch(() => ({}))) as {
        projectId?: string
        title?: string
      }
      if (!(await loadProjects()).some((x) => x.id === projectId)) return bad(c, t('项目不存在'), 404)
      const at = now()
      const copy: Design = {
        ...structuredClone(d),
        id: randomUUID(),
        projectId,
        title: String(title || t('{name} 副本', { name: d.title })).slice(0, 100),
        images: d.images.map((i) => ({ ...i, status: 'idle' as const, error: undefined })),
        messages: [],
        annotations: [],
        rev: 0,
        createdAt: at,
        updatedAt: at,
      }
      await cp(imagesDir(d.id), imagesDir(copy.id), { recursive: true }).catch(() => {})
      await save(copy, false)
      return c.json(copy, 201)
    })
    // 移到别的 UI 项目
    .post('/:id/move', async (c) => {
      const d = await get(c.req.param('id'))
      if (!d) return bad(c, t('设计不存在'), 404)
      const { projectId } = (await c.req.json().catch(() => ({}))) as { projectId?: string }
      if (!(await loadProjects()).some((x) => x.id === projectId)) return bad(c, t('项目不存在'), 404)
      d.projectId = projectId!
      await save(d)
      return c.json(meta(d))
    })
    .get('/:id/job', async (c) => c.json(view(jobs.get(c.req.param('id')))))
    .post('/:id/stop', async (c) => {
      const id = c.req.param('id')
      const j = jobs.get(id)
      // 停的是不经 AI 的活（出图）；AI 这一轮由面板的对话停
      j?.abort.abort()
      return c.json(view(j))
    })
    .get('/:id/export', async (c) => {
      const d = await get(c.req.param('id'))
      if (!d) return bad(c, t('设计不存在'), 404)
      const format = c.req.query('format')
      const pack =
        format === 'react' && d.kind === 'web' ? await reactExport(d) : await buildExport(d, format === 'json')
      return c.body(new Uint8Array(pack.data), 200, {
        'Content-Type': pack.type,
        'Content-Disposition': `attachment; filename="${pack.name}"; filename*=UTF-8''${encodeURIComponent(pack.name)}`,
      })
    })
    // 直接导出到项目目录：<项目>/UI/<设计名>/，导入工具可以直接读
    .post('/:id/export-to-project', async (c) => {
      const d = await get(c.req.param('id'))
      if (!d) return bad(c, t('设计不存在'), 404)
      const p = (await loadProjects()).find((x) => x.id === d.projectId)
      if (!p?.path) return bad(c, t('这个项目还没有选择目录'))
      const files = await exportFiles(d)
      const { dir, clean } = await pickExportDir(path.join(p.path, 'UI'), files.name, d.id)
      // 同一个设计再导出：先清掉上次的贴图和图片目录，删掉的不残留
      if (clean)
        for (const sub of ['Textures', 'images']) await rm(path.join(dir, sub), { recursive: true, force: true })
      for (const f of files.files) {
        await mkdir(path.dirname(path.join(dir, f.name)), { recursive: true })
        await writeFile(path.join(dir, f.name), f.data)
      }
      await writeFile(path.join(dir, EXPORT_MARK), JSON.stringify({ designId: d.id, title: d.title }, null, 2))
      return c.json({ dir })
    })

  // 照原画还原的几个接口，见 design-restore.ts
  routes.route(
    '/',
    restoreRoutes({
      get,
      save: (d) => save(d),
      storeImage,
      imagesDir,
      askJson,
      systemNote,
      busy: (id) => jobs.get(id)?.status === 'running',
      reply: (c, d) => c.json({ ...d, job: view(jobs.get(d.id)) }),
      now,
      // 拆件图走设置里的图片 CLI：它能带参考图（原画），本机生图是文生图 / 图生图，摆不出拆开的件
      generateWithRef: async (d, prompt, ref, abort) => {
        let out: Buffer | undefined
        await cliGenerate(prompt, 1, { abort, scope: `design:${d.id}`, outChars: 0 }, (b) => (out ??= b), [ref])
        if (!out) throw new Error(t('图片 CLI 没有交回图片'))
        return out
      },
    }),
  )

  return {
    routes,
    /** 读一遍 UI 项目（启动时调：顺带把旧的 UI 项目归到面板项目） */
    loadProjects,
    /** 设计对话的一轮开始（面板的 tools(run)，插件接口 23） */
    openTurn,
    running: () => [...jobs.values()].filter((j) => j.status === 'running').length,
    /** 插件关掉、删除、升级前：停掉还在跑的设计任务，关掉无头浏览器 */
    stop: () => {
      for (const j of jobs.values()) j.abort.abort()
      headless.closeAll()
    },
  }
}
