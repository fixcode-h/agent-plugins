import type { LucideIcon } from 'lucide-react'
import type { ComponentType, ReactNode } from 'react'
import type { LastRunMarks } from '../gt-flow/last-run.ts'
import type { EditResult, GtPath, GtScript, GtStep } from '../../../../shared/gt-script/index.ts'

/**
 * 编辑页的视图（定稿 9.1「一份数据，三种看法」，协议第 14 节的视图注册表）：列表、流程图、JSON 都是同一份数据的看法。
 * 视图只拿数据、选中和改的入口，不自己读写文件；加一种视图：写一个组件、registerView 一次（流程图在 gt-flow 里注册自己）
 */
export interface ViewProps {
  doc: GtScript
  /** 应用一次改动；做不了的（返回 undefined）带一句 what 提示 */
  onChange: (r: EditResult | GtScript | undefined, what?: string) => boolean
  selected: GtPath[]
  onSelect: (paths: GtPath[]) => void
  /** 试一下这一步（连着编辑器时才有） */
  onTry?: (path: GtPath) => void
  /** 撤销、重做（流程图放在画布底部的工具条上，效果图 1） */
  history?: { undo: () => void; redo: () => void; canUndo: boolean; canRedo: boolean }
  /** 流程图进到了哪个块里面（子图）；列表、JSON 视图不管 */
  scope?: GtPath
  /** 双击块进到里面、双击「调用脚本」打开那个脚本 */
  onEnter?: (path: GtPath, step: GtStep) => void
  /** 回到上一层 */
  onLeave?: () => void
  /** 直接换到某一层（子图的 key，'' 是最外层）：跟随运行时跑进子图用 */
  onScope?: (key: string) => void
  /**
   * 运行中的进度或上次运行的结果：按步骤 id 标状态，视图自己决定怎么画；
   * ms 每步用时、phases 每段小结（上次运行，全面审视 U3）
   */
  run?: {
    at?: string
    status?: Record<string, 'ok' | 'fail' | 'run' | 'skip'>
    ms?: Record<string, number>
    phases?: LastRunMarks['phases']
  }
  /** 「核对所有对象」后此刻找不到对象的步骤（id 或路径），流程图上标黄 */
  missing?: ReadonlySet<string>
  /**
   * 外壳给的视图工具条（全面审视 U1：视图切换、试这一步，从顶栏挪下来）：视图自己决定放哪
   * （流程图浮在画布左上角，列表放在「步骤」那一行，JSON 放在原文上面）
   */
  bar?: ReactNode
}

export interface ViewDef {
  id: string
  label: () => string
  icon: LucideIcon
  /** 小的在前 */
  order: number
  Component: ComponentType<ViewProps>
}

const views: ViewDef[] = []

export function registerView(v: ViewDef) {
  const i = views.findIndex((x) => x.id === v.id)
  if (i >= 0) views[i] = v
  else views.push(v)
  views.sort((a, b) => a.order - b.order)
}

export const allViews = () => views
