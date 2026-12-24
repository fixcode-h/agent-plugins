import type { PluginConfirm } from '../../sdk/server.ts'
import { BridgeError } from './instances.ts'
import type { OpCtx } from './ops.ts'
import { t } from './util.ts'

/** 对话里弹确认卡；不在对话里、或用户拒绝时抛错（原因带给 Agent） */
export async function ask(ctx: OpCtx, req: PluginConfirm) {
  if (!ctx.confirm) throw new BridgeError(t('这一步要你确认，但这次调用不在对话里，没法弹出确认卡片'))
  const r = await ctx.confirm(req)
  if (!r.allow) throw new BridgeError(t('你拒绝了：{msg}', { msg: r.message || req.title }))
}
