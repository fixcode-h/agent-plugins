import type { ComponentType } from 'react'
import type { GtPath } from '../../../../shared/gt-script/index.ts'

/**
 * 步骤回包里有专门画法的那几项（乱点结果……）：一种一个文件，按 payload 的键登记。
 * 「这一步」的结果（StepResult）和报告的一行（ReportRow）都查这张表，画了的键不再进值树；
 * 加新的：写一个组件、在 views.ts 登记一行
 */
export interface PayloadViewProps {
  project: string
  payload: Record<string, unknown>
  /** 这一步在脚本里的路径（对不上节点时没有） */
  at?: GtPath
  /** 这一步通过了没有（比图失败时用红色强调）；不知道时没有 */
  ok?: boolean
  /** 报告里画成紧凑的一两行，「这一步」里画完整的 */
  compact?: boolean
}

export interface PayloadView {
  key: string
  View: ComponentType<PayloadViewProps>
}

const views: PayloadView[] = []

export function registerPayloadView(v: PayloadView) {
  const i = views.findIndex((x) => x.key === v.key)
  if (i >= 0) views[i] = v
  else views.push(v)
}

/** 这份回包里有专门画法的项 */
export const payloadViewsOf = (payload?: Record<string, unknown>) =>
  payload ? views.filter((v) => payload[v.key] !== undefined) : []

export const viewedKeys = () => new Set(views.map((v) => v.key))
