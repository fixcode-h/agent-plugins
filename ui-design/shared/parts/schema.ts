import { z } from 'zod'
import { Box } from '../restore/schema.ts'

/**
 * 拆件包（设计稿：项目文件 designs/UI设计流程重设计-设计稿.md 第五节）：确认模板后，GPT 按类别出几张拆解图
 * （透明底，出不了透明才用纯绿底；一格一件、不带字），设计 AI 自己看图、裁切（crop_parts）、贴回原画对位（place_parts），
 * 用户确认件没问题后再按元素表拼界面（build_from_parts）。
 * 名字、类型、状态、父子关系、文字由 AI 定；框、对位分、重复的位置由面板算。存在设计里（Design.parts），
 * 同时写一份 manifest.json 到设计目录 parts/<模板 id>/，之后的对话和外部工具都能读
 */

/** 件的类型：AI 切件时给，搭界面时换成还原编译器的元素类型（PART_TO_ELEMENT） */
export const PART_KINDS = [
  'background',
  'panel',
  'button',
  'tab',
  'slot',
  'bar',
  'frame',
  'icon',
  'portrait',
  'deco',
] as const
export type PartKind = (typeof PART_KINDS)[number]

/** 一件的几种状态：中件拆解图里同一个控件的各态排一行，从左到右常态、悬停、按下、禁用 / 选中 */
export const PART_STATES = ['normal', 'hover', 'pressed', 'disabled', 'selected'] as const
export type PartState = (typeof PART_STATES)[number]

/**
 * 部件图分两类（用户 2026-12-03 定）：background 一张背景图（整屏背景，不带任何界面元素），
 * parts 零部件图（整张透明底、不标编号，一张不放太多，分几张由出图工具自己定）。
 * large / medium / icon 是以前按类别出三张的旧数据，读得出来，不再出
 */
export const SHEET_CATEGORIES = ['background', 'parts'] as const
export type SheetCategory = (typeof SHEET_CATEGORIES)[number]
const ALL_SHEET_CATEGORIES = [...SHEET_CATEGORIES, 'large', 'medium', 'icon'] as const
/** 零部件图最多几张（用户 2026-12-03 晚：别拆这么多张，张数越多画风越容易跑） */
export const MAX_PART_SHEETS = 3
/** 一张零部件图最多几件（同上：一张多放些，清晰度可以低一点，样式一致更要紧） */
export const MAX_PARTS_PER_SHEET = 20
/** 一件的 look 最多几个字：400 太紧，121 号对话里描述大面板的 look 被退回了两次 */
export const PART_LOOK_MAX = 800

/**
 * 部件清单（用户 2026-12-03：先把要出的部件一起列出来，再顶着生图的并发上限同时出）：
 * 设计 AI 看原画列出所有部件、按类分成几张，面板照清单每张一个请求并发出图，背景图一起出。
 * look 是英文描述，原样写进给图片模型的需求单
 */
export const PartsPlan = z.object({
  sheets: z
    .array(
      z.object({
        title: z.string().trim().max(40).default(''),
        parts: z
          .array(
            z.object({
              name: z.string().trim().min(1).max(60),
              look: z.string().trim().max(PART_LOOK_MAX).default(''),
            }),
          )
          .min(1)
          .max(MAX_PARTS_PER_SHEET),
      }),
    )
    .min(1)
    .max(MAX_PART_SHEETS),
  background: z.string().trim().max(600).default(''),
})
export type PartsPlan = z.infer<typeof PartsPlan>

/** 面板按连通块算出的切块建议：编号从 1 开始，坐标是拆解图像素 */
export const PartsBlock = Box.extend({
  n: z.number().int().min(1),
  /** 被切进了哪一件（AI 用编号切了以后记上，页面上点拆解图能看到） */
  part: z.string().optional(),
})
export type PartsBlock = z.infer<typeof PartsBlock>

export const PartsSheet = z.object({
  id: z.string(),
  category: z.enum(ALL_SHEET_CATEGORIES),
  /** 设计目录 images/ 下的文件 */
  file: z.string(),
  width: z.number(),
  height: z.number(),
  blocks: z.array(PartsBlock).max(400).default([]),
  /** 出这张图失败了：写原因，AI 从原画抠这一类 */
  error: z.string().optional(),
  /** 出这张用的描述：按标注重出这一张时照它画，再加上标注的意见 */
  prompt: z.string().max(12000).optional(),
})
export type PartsSheet = z.infer<typeof PartsSheet>

export const PartText = z.object({
  content: z.string().max(400).default(''),
  /** 字的像素高度（原画像素） */
  px: z.number().min(1).default(16),
  color: z.string().default('#FFFFFFFF'),
  align: z.enum(['left', 'center', 'right']).default('left'),
  bold: z.boolean().default(false),
})
export type PartText = z.infer<typeof PartText>

export const PartsElement = z.object({
  /** 件的 id（snake_case），各态共用一个 id */
  id: z.string().regex(/^[A-Za-z0-9_-]+$/),
  /** 控件名（PascalCase），之后就是控件树里的名字 */
  name: z.string().max(80).default(''),
  kind: z.enum([...PART_KINDS, 'text']),
  /** 能九宫格拉伸（面板、底框、按钮底） */
  nineSlice: z.boolean().optional(),
  /** 每种状态一张透明 PNG（设计目录 images/ 下的文件）；文字没有 */
  states: z.partialRecord(z.enum(PART_STATES), z.string()).default({}),
  /** 在原画里的位置（原画像素）：place_parts 算出来的，从原画抠的就是抠的那块 */
  box: Box.optional(),
  /** 重复出现的其余位置（原画像素，和 box 同样大小） */
  instances: z
    .array(z.object({ x: z.number(), y: z.number() }))
    .max(200)
    .default([]),
  /** 和原画那一块对上的分数（0~1）；低于 PARTS_MIN_SCORE 的标「要看」 */
  score: z.number().optional(),
  /** 件从哪来 */
  from: z.enum(['sheet', 'concept', 'psd', 'upload']).default('sheet'),
  /** 从拆解图切的：哪张、哪几块（或自己画的框） */
  sheet: z.string().optional(),
  blocks: z.array(z.number().int()).max(40).optional(),
  cut: Box.optional(),
  /** 文字项（不出图，编成文字控件） */
  text: PartText.optional(),
  /** AI 写的一句说明 */
  note: z.string().max(400).optional(),
})
export type PartsElement = z.infer<typeof PartsElement>

/**
 * 五步流程（用户 2026-12-03 定：原画 → 部件图 → 白模 → 生图 → 导出）里部件之后的进度：
 * sheets 部件图出好了，AI 搭白模 → review 白模搭好了，停下等用户调整、确认 →
 * confirmed 用户确认白模，这一轮生图 → built 生图出完了（出完自动交给 AI 校对一次），之后就是平常的设计对话
 */
export const PARTS_STATUS = ['sheets', 'review', 'confirmed', 'built'] as const
export type PartsStatus = (typeof PARTS_STATUS)[number]

export const PartsManifest = z.object({
  version: z.literal(1).default(1),
  /** 针对哪张模板（原画 id） */
  concept: z.string(),
  /** 模板原画的尺寸（元素框的单位） */
  art: z.object({ width: z.number(), height: z.number() }),
  designSize: z.object({ X: z.number(), Y: z.number() }),
  status: z.enum(PARTS_STATUS).default('sheets'),
  source: z
    .object({
      /** 拆解图从哪来（拆解图来源注册表的 id：gpt-image、upload…；没有拆解图、全从原画抠的是 none） */
      sheets: z.string().default('none'),
      /** 出拆解图用的 ChatGPT 对话（GPT 生图提供方交回的） */
      conversation: z.string().optional(),
      at: z.string().default(''),
    })
    .default({ sheets: 'none', at: '' }),
  sheets: z.array(PartsSheet).max(8).default([]),
  elements: z.array(PartsElement).max(300).default([]),
  warnings: z.array(z.string()).max(40).default([]),
})
export type PartsManifest = z.infer<typeof PartsManifest>

/** 切图照部件图的哪一块画：哪张部件图 + 块编号（几块合成一件），或自己画的框（部件图像素） */
export const PartRef = z.object({
  sheet: z.string().min(1),
  blocks: z.array(z.number().int().min(1)).max(40).optional(),
  box: Box.optional(),
})
export type PartRef = z.infer<typeof PartRef>

/** 对位分低于它的件标「要看」，界面上默认先列出来 */
export const PARTS_MIN_SCORE = 0.6

/** 这张模板的件已经确认（或已经拼好了）：不用再拆 */
export const partsSettled = (p: PartsManifest | undefined, concept: string) =>
  !!p && p.concept === concept && (p.status === 'confirmed' || p.status === 'built')

/** 要用户看一眼的件：对位分低、没对上位置、从原画抠的 */
export const partNeedsLook = (e: PartsElement) =>
  e.kind !== 'text' && (!e.box || (e.from === 'sheet' && (e.score ?? 0) < PARTS_MIN_SCORE))
