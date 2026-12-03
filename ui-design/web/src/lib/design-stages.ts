import { t } from '@shared/i18n'

/**
 * UI 设计的流程条：原画 → 拆件 → 界面 → 导出（2026-12-03 重设计，原来是风格 / 原画 / 模板 / 界面 / 切图 / 导出六步：
 * 风格并进原画（标题栏的风格按钮常驻），「用这张做模板」是原画里的动作，切图并进拆件）。
 * 按设计里已有的东西推出每一步的状态，第一个没做完的就是「当前」。顺序不强制：不出原画直接搭界面时原画、拆件记为跳过
 */
export type StageId = 'concept' | 'parts' | 'ui' | 'export'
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
  /** 模板的件表到哪一步了（没有件表不写） */
  parts?: 'sheets' | 'review' | 'confirmed' | 'built'
  /** 控件树里有没有东西（根下面有子控件） */
  hasTree: boolean
  /**
   * 正在跑哪一步：concepts 出原画（直接出图，或设计 AI 在写原画描述），parts 出拆解图 / 切件对位，
   * design 搭界面、改界面、出切图。以前设计 AI 的每一轮都算「界面」，出原画时界面一步也在转圈（用户 2026-12-03）
   */
  running?: 'concepts' | 'parts' | 'design'
}

/** 这一轮 AI 在做哪一步：页面按任务阶段和设计的进度推出来 */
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
  if (o.phase === 'images') return 'design'
  // 确认了模板、件还没确认：这一轮在切件对位（确认后那一轮是按件拼界面，算界面）
  if (o.approved) return o.parts === 'confirmed' || o.parts === 'built' ? 'design' : 'parts'
  // 没有模板也没搭界面：这一轮是在出原画
  return o.hasTree ? 'design' : 'concepts'
}

export function designStages(i: StageInput): Stage[] {
  const partsDone = i.parts === 'confirmed' || i.parts === 'built'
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
      label: t('拆件'),
      done: partsDone,
      skipped: !i.approved && i.hasTree,
      busy: i.running === 'parts',
      hint:
        i.parts === 'review'
          ? t('看一眼切好的件，没问题点「确认件，开始拼界面」')
          : t('确认模板后 GPT 出拆解图，AI 切件、贴回原画对位'),
    },
    {
      id: 'ui',
      label: t('界面'),
      done: i.hasTree,
      busy: i.running === 'design',
      hint: t('让 AI 照着件或描述搭界面，之后在对话里改'),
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
