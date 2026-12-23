import type { StepRun } from '../run-state.ts'

/**
 * 节点按运行状态染浅底（照面板工作流节点：完成浅绿、运行中青色描框带呼吸光、失败浅红、跳过变淡）。
 * node-running 是面板 index.css 里的呼吸光，和工作流运行中的节点一样
 */
export const RUN_LOOK: Record<StepRun['status'], string> = {
  running: 'node-running ue:bg-[color-mix(in_oklab,var(--run)_7%,var(--card))] ue:ring-1 ue:ring-run/60',
  passed: 'ue:bg-[color-mix(in_oklab,var(--success)_8%,var(--card))] ue:ring-1 ue:ring-success/30',
  already: 'ue:bg-[color-mix(in_oklab,var(--success)_5%,var(--card))] ue:ring-1 ue:ring-success/20',
  failed: 'ue:bg-[color-mix(in_oklab,var(--danger)_6%,var(--card))] ue:ring-1 ue:ring-danger/40',
  // 没跑到：只把内容调淡，卡片底色保持不透明（整块半透明会透出画布网点和后面的连线）
  skipped: 'ue:*:opacity-55',
  // 附带 GM 出错只记一笔：节点本身不会是这个状态（附带 GM 不是节点），留着让表完整
  warned: 'ue:bg-[color-mix(in_oklab,var(--warning)_6%,var(--card))] ue:ring-1 ue:ring-warning/40',
}
