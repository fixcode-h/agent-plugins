/**
 * 现场改动的两道钩子的纯判断（单测不拉面板模块，读盘、读记录由 hooks.ts 注入）：
 * - 项目规则写了不用 Live Coding 时，Agent 调 ue_editor action=livecoding 前拦下并引出那句规则；
 * - 这个对话在运行时改过、还没撤回的，和改了资源还没保存的，结束这一轮前列出来拦一次。两样分开说：
 *   以前资源改动也当成「运行时状态没撤回」，Agent 照着把刚改好的蓝图撤掉了（体检 P13）。
 */
import { isRuntimeChange } from '../safety/touched.ts'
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
  return items.filter(
    (i) => i.ok && !i.undone && isRuntimeChange(i) && i.actor.kind === 'agent' && i.actor.taskId === taskId,
  )
}

export function changesText(list: HistoryItem[]): string {
  const lines = list.slice(-8).map((i) => `- ${i.summary}（${i.at.slice(11, 19)}）`)
  const more = list.length > 8 ? `\n- 还有 ${list.length - 8} 处更早的` : ''
  return (
    `这个对话在编辑器 / 游戏里改过 ${list.length} 处运行时状态，还没撤回：\n${lines.join('\n')}${more}\n` +
    '结束前处理：验证用完的用 ue_undo 撤回；要留着的在结论里写明留了哪些、为什么（例如修复就是要改这个值，之后会改进资源）。只提醒这一次'
  )
}

/** 改了没保存的资源：默认是要留下的，提醒去存，不是去撤 */
export function unsavedText(packages: string[]): string {
  const more = packages.length > 10 ? `\n- 还有 ${packages.length - 10} 个` : ''
  return (
    `这个对话改过 ${packages.length} 个资源，还没保存，关掉编辑器就没了：\n${packages
      .slice(0, 10)
      .map((p) => `- ${p}`)
      .join('\n')}${more}\n` +
    '要留下的用 ue_save 保存（会先编译）；只是试一下的用 ue_undo 或 ue_asset action=revert 放弃；用户说了先不保存就在结论里写明。只提醒这一次'
  )
}
