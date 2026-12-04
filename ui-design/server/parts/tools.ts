import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { Img } from '../image.ts'
import { encodePng } from '../image.ts'
import { drawBlocks } from '../../shared/parts/blocks.ts'
import {
  MAX_PART_SHEETS,
  MAX_PARTS_PER_SHEET,
  PART_LOOK_MAX,
  PartsPlan,
  type PartsManifest,
} from '../../shared/parts/schema.ts'
import type { RestoreThresholds } from '../../shared/restore/thresholds.ts'

/**
 * 部件图的设计工具：parts_sheets 看部件图和块编号（五步流程，用户 2026-12-03 定）。
 * 以前的 crop_parts / place_parts / build_from_parts（AI 切件、对位、按件拼树）去掉了：
 * 白模由 AI 照部件图和原画直接搭带语义的树，生图时 add_images 写 part，面板从部件图截那一块交给生图重画
 */

export interface PartsSession {
  stage: 'plan' | 'white' | 'images' | 'built'
  /** 列清单轮 AI 交上来的部件清单：这一轮结束面板照它并发出部件图 */
  plan?: PartsPlan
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
  cache: { keyed: Map<string, Img> }
}

type Result = { text: string; isError?: boolean }
const err = (text: string): Result => ({ text, isError: true })
export const PARTS_TOOLS = [
  {
    name: 'parts_sheets',
    description:
      '列部件清单（模板确认后还没有部件图的那一轮）：plan 写 {sheets:[{title, parts:[{name, look}]}], background}，面板照它同时出几张零部件图和背景图，出好后自动让你搭白模。' +
      '之后不带参数调：列出这张模板的部件图：零部件图（透明底、不带字，一块一个部件，同一控件各态一行，从左到右常态、悬停、按下、禁用 / 选中）和背景图。' +
      '每张零部件图给一张画好块编号的预览图（文件，用读图的能力看）和块的列表（编号 n 和部件图像素坐标）。搭白模时用它认清有哪些部件；生图时 add_images 的 part 写 {sheet, blocks}。',
    inputSchema: {
      type: 'object',
      properties: {
        plan: {
          type: 'object',
          description: `只在列清单那一轮写：sheets 是几张零部件图（最多 ${MAX_PART_SHEETS} 张，每张 parts 最多 ${MAX_PARTS_PER_SHEET} 件，name 中文短名、look 英文描述形状材质颜色，不超过 ${PART_LOOK_MAX} 字），background 是背景图的英文描述`,
        },
      },
    },
  },
] as const

/** 五步流程（2026-12-03）下掉的拆件工具：旧习惯调用时说清改用什么，留一版 */
export const RETIRED_PARTS_TOOLS: Record<string, string> = {
  crop_parts:
    'crop_parts 已经去掉了：现在是「部件图 → 白模 → 生图」。不用切件：搭白模直接用 replace_widget / add_widgets 照部件图和原画搭；生图时 add_images 写 part {sheet, blocks}，面板从部件图截那一块交给生图重画。',
  place_parts: 'place_parts 已经去掉了：白模的位置照原画量（view_image / inspect_image），直接写进控件。',
  build_from_parts:
    'build_from_parts 已经去掉了：白模由你用 replace_widget / add_widgets 一次搭出带语义的树（重复的抽成子控件 + 列表 + 假数据）。',
}

export const PARTS_TOOL_NAMES = new Set<string>(PARTS_TOOLS.map((x) => x.name))

async function preview(p: PartsSession, name: string, img: Img) {
  await mkdir(p.dir, { recursive: true })
  const file = path.join(p.dir, `${name}.png`)
  await writeFile(file, encodePng(img))
  return file
}

async function sheetsTool(p: PartsSession): Promise<Result> {
  const m = p.manifest
  if (!m.sheets.length)
    return { text: '这次没有部件图（生图方式出不了）：白模照原画搭，生图写 ref 从原画抠或按描述生成。' }
  const out = []
  for (const s of m.sheets) {
    if (s.error || !s.file) {
      out.push({ id: s.id, category: s.category, error: `没出来：${s.error ?? ''}，这部分照原画做` })
      continue
    }
    if (s.category === 'background') {
      out.push({
        id: s.id,
        category: s.category,
        size: `${s.width}x${s.height}`,
        file: await preview(p, s.id, await p.read(s.file)),
      })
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
    text: `${JSON.stringify({ sheets: out })}\nblocks 每项是 [编号, x, y, w, h]（部件图像素）。用读图的能力看 preview 判断每块是什么；生图时 add_images 的 part 写 {"sheet": id, "blocks": [编号]}，背景图写 {"sheet": "sheet-background"}。`,
  }
}

function planTool(p: PartsSession, raw: unknown): Result {
  if (p.stage !== 'plan')
    return err('部件图已经出好了，不用再列清单：不带参数调 parts_sheets 看部件图。要整套重出，让用户点「重出部件图」。')
  const r = PartsPlan.safeParse(typeof raw === 'string' ? safeJson(raw) : raw)
  if (!r.success)
    return err(
      `清单格式不对：${r.error.issues.map((i) => `${i.path.join('.') || 'plan'}：${i.message}`).join('；')}。` +
        `sheets 最多 ${MAX_PART_SHEETS} 张、每张 parts 1–${MAX_PARTS_PER_SHEET} 件，每件 {name, look}（look 不超过 ${PART_LOOK_MAX} 字），plan 原样传 JSON 对象。`,
    )
  p.plan = r.data
  p.changed = true
  const n = r.data.sheets.reduce((k, s) => k + s.parts.length, 0)
  return {
    text: `清单记下了：${r.data.sheets.length} 张零部件图、${n} 件，加一张背景图。这一轮结束后面板同时出这些图，出好后会自动让你照部件图搭白模。现在回复一句列了什么，然后结束这一轮，不要搭控件、不要 add_images。`,
  }
}

const safeJson = (s: string) => {
  try {
    return JSON.parse(s)
  } catch {
    return s
  }
}

/** 部件图工具的入口：design-mcp.ts 在有部件图的这几轮转过来 */
export async function callPartsTool(
  p: PartsSession,
  name: string,
  args: Record<string, unknown> = {},
): Promise<Result> {
  try {
    if (name === 'parts_sheets' && (p.stage === 'plan' || args.plan !== undefined)) return planTool(p, args.plan)
    if (name === 'parts_sheets') return await sheetsTool(p)
    return err(RETIRED_PARTS_TOOLS[name] ?? `没有这个工具：${name}`)
  } catch (e) {
    return err(`${name} 出错：${(e as Error).message}`)
  }
}
