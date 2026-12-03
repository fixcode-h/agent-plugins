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

/** 拆解图按类别分张：一张图一个类别，几张之间互不依赖、并发出 */
export const SHEET_CATEGORIES = ['large', 'medium', 'icon'] as const
export type SheetCategory = (typeof SHEET_CATEGORIES)[number]

/** 面板按连通块算出的切块建议：编号从 1 开始，坐标是拆解图像素 */
export const PartsBlock = Box.extend({
  n: z.number().int().min(1),
  /** 被切进了哪一件（AI 用编号切了以后记上，页面上点拆解图能看到） */
  part: z.string().optional(),
})
export type PartsBlock = z.infer<typeof PartsBlock>

export const PartsSheet = z.object({
  id: z.string(),
  category: z.enum(SHEET_CATEGORIES),
  /** 设计目录 images/ 下的文件 */
  file: z.string(),
  width: z.number(),
  height: z.number(),
  blocks: z.array(PartsBlock).max(400).default([]),
  /** 出这张图失败了：写原因，AI 从原画抠这一类 */
  error: z.string().optional(),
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
 * 拆件的进度：sheets 拆解图出好了（或出图失败、只能从原画抠）→ review 设计 AI 切完、对完位，等用户确认 →
 * confirmed 用户确认了，下一轮拼界面 → built 已经按件拼好控件树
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

/** 对位分低于它的件标「要看」，界面上默认先列出来 */
export const PARTS_MIN_SCORE = 0.6

/** 这张模板的件已经确认（或已经拼好了）：不用再拆 */
export const partsSettled = (p: PartsManifest | undefined, concept: string) =>
  !!p && p.concept === concept && (p.status === 'confirmed' || p.status === 'built')

/** 要用户看一眼的件：对位分低、没对上位置、从原画抠的 */
export const partNeedsLook = (e: PartsElement) =>
  e.kind !== 'text' && (!e.box || (e.from === 'sheet' && (e.score ?? 0) < PARTS_MIN_SCORE))
