/**
 * 现场改动的两道钩子的纯判断（单测不拉面板模块，读盘、读记录由 hooks.ts 注入）：
 * - 项目规则写了不用 Live Coding 时，Agent 调 ue_editor action=livecoding 前拦下并引出那句规则；
 * - 这个对话在运行时改过、还没撤回的（ue_undo 能撤的那些记录），结束这一轮前列出来拦一次。
 */
import type { HistoryItem } from '../types.ts'

/** 一行里说了 Live Coding 并且是在禁止它 */
const LC = /live\s*-?\s*coding|livecoding|热重载\s*c\+\+|实时编码/i
const BAN = /禁止|不要|不许|不能|别用|不用|勿|严禁|don'?t|do not|never|avoid|forbid/i

/** 规则文件里禁用 Live Coding 的那一行（没有返回空串） */
export function liveCodingBan(text: string): string {
  for (const raw of text.split('\n')) {
    const line = raw.trim().replace(/^[-*#>\s]+/, '')
    if (line && LC.test(line) && BAN.test(line)) return line.slice(0, 200)
  }
  return ''
}

export const isLiveCodingCall = (name: string, input: Record<string, unknown>) =>
  /(^|_)ue_editor$/.test(name) && input.action === 'livecoding'

/** 这个对话改的、能撤回、还没撤回、成功了的运行时改动 */
export function openChanges(items: HistoryItem[], taskId: string): HistoryItem[] {
  return items.filter((i) => i.ok && i.undo && !i.undone && i.actor.kind === 'agent' && i.actor.taskId === taskId)
}

export function changesText(list: HistoryItem[]): string {
  const lines = list.slice(-8).map((i) => `- ${i.summary}（${i.at.slice(11, 19)}）`)
  const more = list.length > 8 ? `\n- 还有 ${list.length - 8} 处更早的` : ''
  return (
    `这个对话在编辑器 / 游戏里改过 ${list.length} 处运行时状态，还没撤回：\n${lines.join('\n')}${more}\n` +
    '结束前处理：验证用完的用 ue_undo 撤回；要留着的在结论里写明留了哪些、为什么（例如修复就是要改这个值，之后会改进资源）。只提醒这一次'
  )
}
