import { t } from '@shared/i18n'

/**
 * UI 设计的流程条：原画 → 部件图 → 白模 → 生图 → 导出（用户 2026-12-03 定的五步，原来是原画 / 拆件 / 界面 / 导出）。
 * 部件图：确认模板后生图把原画拆成零部件图（透明底）和背景图；白模：AI 照部件图搭正式布局（带文字样式和颜色，图片位先空着），
 * 搭完停下等用户调整、确认；生图：每个图片位照部件图那一块按精确尺寸重画。
 * 按设计里已有的东西推出每一步的状态，第一个没做完的就是「当前」。顺序不强制：不出原画直接搭界面时原画、部件图、生图记为跳过
 */
export type StageId = 'concept' | 'parts' | 'ui' | 'images' | 'export'
export type StageState = 'done' | 'current' | 'todo' | 'skipped' | 'busy'

export interface Stage {
  id: StageId
  label: string
  state: StageState
  /** 当前这一步要做什么（给悬停提示和标题行的说明） */
  hint: string
}

export interface StageInput {
  concepts: number
  approved: boolean
  /** 模板的件表到哪一步了（没有部件图不写）：sheets 部件图出好 / review 白模搭好 / confirmed 白模确认、生图 / built 生图出完 */
  parts?: 'sheets' | 'review' | 'confirmed' | 'built'
  /** 控件树里有没有东西（根下面有子控件） */
  hasTree: boolean
  /**
   * 正在跑哪一步：concepts 出原画，parts 出部件图，ui 搭白模、改界面，images 生图
   */
  running?: 'concepts' | 'parts' | 'ui' | 'images'
}

/** 这一轮在做哪一步：页面按任务阶段和设计的进度推出来 */
export function runningStage(o: {
  phase?: string
  running: boolean
  approved: boolean
  parts?: StageInput['parts']
  hasTree: boolean
}): StageInput['running'] {
  if (!o.running) return undefined
  if (o.phase === 'concepts') return 'concepts'
  if (o.phase === 'parts') return 'parts'
  if (o.phase === 'images') return 'images'
  // 确认了模板还没有部件图：这一轮 AI 在列部件清单，算部件图这一步
  if (o.approved && !o.parts) return 'parts'
  // 确认了模板：白模确认后这一轮在列切图（生图），之前是在搭白模
  if (o.approved) return o.parts === 'confirmed' ? 'images' : 'ui'
  // 没有模板也没搭界面：这一轮是在出原画
  return o.hasTree ? 'ui' : 'concepts'
}

export function designStages(i: StageInput): Stage[] {
  const whiteDone = i.parts === 'confirmed' || i.parts === 'built'
  // 不走原画直接搭界面：部件图、生图都跳过
  const direct = !i.approved && i.hasTree
  const base: { id: StageId; label: string; done: boolean; skipped?: boolean; busy?: boolean; hint: string }[] = [
    {
      id: 'concept',
      label: t('原画'),
      done: i.approved,
      skipped: !i.approved && !i.concepts && i.hasTree,
      busy: i.running === 'concepts',
      hint: i.concepts
        ? t('在原画上标出要改的地方，满意了点「用这张做模板」')
        : t('描述想要的界面，先出几张整屏原画给你挑'),
    },
    {
      id: 'parts',
      label: t('部件图'),
      done: !!i.parts,
      skipped: direct,
      busy: i.running === 'parts',
      hint: t('确认模板后生图把原画拆成零部件图（透明底、不带字）和一张背景图'),
    },
    {
      id: 'ui',
      label: t('白模'),
      done: whiteDone || direct,
      busy: i.running === 'ui',
      hint:
        i.parts === 'review'
          ? t('白模搭好了：在画布上调整，没问题点「白模好了，开始生图」')
          : t('AI 照部件图和原画搭正式布局：文字样式和颜色都是正式的，图片位先空着'),
    },
    {
      id: 'images',
      label: t('生图'),
      done: i.parts === 'built',
      skipped: direct,
      busy: i.running === 'images',
      hint: t('每个图片位照部件图那一块按精确尺寸重画，透明底；出完 AI 自动校对'),
    },
    { id: 'export', label: t('导出'), done: false, hint: t('点右上角的导出，给 UE 或网页用') },
  ]
  let current = false
  return base.map((s) => {
    let state: StageState
    if (s.busy) state = 'busy'
    else if (s.done) state = 'done'
    else if (s.skipped) state = 'skipped'
    else if (!current) state = 'current'
    else state = 'todo'
    if (state === 'current' || state === 'busy') current = true
    return { id: s.id, label: s.label, state, hint: s.hint }
  })
}
