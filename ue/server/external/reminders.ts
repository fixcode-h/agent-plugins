import type { McpResult } from '../../../sdk/server.ts'
import { readHistory } from '../history.ts'
import { withTip } from '../json-result.ts'
import { openChanges } from '../live-guard/rules.ts'
import type { OpCtx } from '../ops.ts'
import { liveKeys } from '../undo.ts'
import { c } from '../util.ts'
import { coversLuaNote } from '../uekit/gt-covers/lua-note.ts'

/**
 * 面板对话里靠钩子说的提醒，面板外写进工具的返回（面板 ADR 0114）：那边没有我们的钩子。只对 origin 的调用加，
 * 面板对话照旧由钩子说（live-guard/、uekit/gt-covers/），不说两遍。
 * 项目规则不用 Live Coding 的那条要在动手之前拦，在 editor-tools/livecoding.ts
 */

/** 会改运行中状态的工具：改完数一次还有几处没撤回 */
const RUNTIME_TOOLS = new Set(['ue_set', 'ue_call', 'ue_console', 'ue_gm', 'ue_lua'])
/** 第 1 处说一次，之后每多几处再说 */
const EVERY = 5

const told = new Map<string, number>() // 模块状态：会话 → 上次说的时候记录里有几处，丢了多说一次

async function countNote(ctx: OpCtx, ownerId: string, always: boolean): Promise<string | undefined> {
  const open = openChanges(await readHistory(ctx.project.id), ownerId)
  const last = Math.min(told.get(ownerId) ?? 0, open.length)
  told.delete(ownerId)
  told.set(ownerId, last)
  if (told.size > 500) told.delete(told.keys().next().value!)
  if (!open.length || (!always && last && open.length - last < EVERY)) return undefined
  told.set(ownerId, open.length)
  // PIE 停了、进程关了，改的值跟着没了，也撤不了
  const n = open.filter(await liveKeys(ctx.project)).length
  return n ? `这次会话有 ${n} 处运行时改动没撤回，验证完用 ue_undo 撤回` : undefined
}

export async function afterCall(
  tool: string,
  args: Record<string, unknown>,
  res: McpResult,
  ctx: OpCtx,
): Promise<McpResult> {
  if (!ctx.origin || ctx.actor.kind !== 'agent' || res.isError) return res
  const owner = ctx.actor.taskId
  // 这两步多半是验证收尾：不管上次说到第几处都带上
  const closing = tool === 'ue_save' || (tool === 'ue_editor' && args.action === 'pie_stop')
  try {
    const notes = [
      tool === 'ue_lua' && (await coversLuaNote(owner, ctx.project, args)),
      (closing || RUNTIME_TOOLS.has(tool)) && (await countNote(ctx, owner, closing)),
    ].filter((x) => !!x) as string[]
    return notes.reduce(withTip, res)
  } catch (e) {
    // 事情已经做成了：提醒算不出来不能把它变成失败，Agent 会再做一遍
    c().log.warn('UE：面板外调用的提醒没算出来', { error: (e as Error).message })
    return res
  }
}
