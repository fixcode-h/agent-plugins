import type { PluginConfirm } from '../../sdk/server.ts'
import { BridgeError } from './instances.ts'
import type { OpCtx } from './ops.ts'
import { t } from './util.ts'

/** 要确认却没有地方可以问（定时任务这类没有对话的调用） */
export const nowhereToAsk = () => t('这一步要用户确认，现在没有地方可以问。让用户在 UE 页或面板对话里做')

/**
 * 没同意时给 Agent 的话。面板外的调用（origin）原样用面板给的那句：窗口弹不出来、没人点、用户拒绝在外面是三回事，
 * 套上「你拒绝了」Agent 就分不清了
 */
export const refusal = (ctx: Pick<OpCtx, 'origin'>, message: string, say: () => string) =>
  ctx.origin && message ? message : say()

/** 请用户确认；没地方问、或用户没同意时抛错（原因带给 Agent） */
export async function ask(ctx: OpCtx, req: PluginConfirm) {
  if (!ctx.confirm) throw new BridgeError(nowhereToAsk())
  const r = await ctx.confirm(req)
  if (!r.allow)
    throw new BridgeError(refusal(ctx, r.message, () => t('你拒绝了：{msg}', { msg: r.message || req.title })))
}
