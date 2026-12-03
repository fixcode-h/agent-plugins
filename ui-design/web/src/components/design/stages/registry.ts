/**
 * 阶段视图注册表：每个阶段登记自己要哪些区域（动画面板、画板 / 数据切换、右侧检查器放什么），
 * DesignPage 只按当前阶段取，不再到处写 view === 'concept' 的条件。
 * 以前原画阶段只是把原画盖在画布上，动画面板、控件树检查器都还开着，原画被挤得很小（用户 2026-12-03）
 */

export type StageId = 'ui' | 'concept' | 'restore'

export interface StageView {
  /** 画布下面的动画面板 */
  animation: boolean
  /** 画布左上的「画板 / 数据」切换 */
  boardSwitch: boolean
  /** 右侧检查器：widgets 是控件树 / 图片 / 控件那套，concept 是原画 / 部件图面板，none 收起（还原工作区自带决策卡） */
  inspector: 'widgets' | 'concept' | 'none'
}

const views = new Map<StageId, StageView>() // 模块状态：注册表，页面加载时登记

export function registerStageView(id: StageId, v: StageView) {
  views.set(id, v)
}

export const stageView = (id: StageId): StageView =>
  views.get(id) ?? { animation: true, boardSwitch: true, inspector: 'widgets' }

registerStageView('ui', { animation: true, boardSwitch: true, inspector: 'widgets' })
registerStageView('concept', { animation: false, boardSwitch: false, inspector: 'concept' })
registerStageView('restore', { animation: true, boardSwitch: false, inspector: 'none' })
