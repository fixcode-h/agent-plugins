import { ask } from '../ask.ts'
import { withGrant, type UeGrant } from '../confirm-grants.ts'
import { BridgeError } from '../instances.ts'
import { describe } from '../op-describe.ts'
import type { Kind } from '../op-kind.ts'
import type { OpCtx } from '../ops.ts'
import { t } from '../util.ts'

/**
 * 设成只读的那一档：用户的指令优先（面板 ADR 0070，用户 2026-11-19 定），不再直接报错，
 * 弹确认卡问放不放行；放行不改设置，选「本对话不再询问」时这个对话里同一类不再问（confirm-grants.ts）。
 * 不在对话里（没法弹卡）时 ask 照旧报错
 */
async function readOnlyAsk(ctx: OpCtx, grant: UeGrant, title: string, what: string) {
  // 不在对话里（定时任务、网页外的调用）没法问：按设置拦下，原因写清是哪一档
  if (!ctx.confirm) throw new BridgeError(t('{title}（这次调用没法弹确认卡片，按设置拦下）：{what}', { title, what }))
  await ask(ctx, withGrant(grant, { title, detail: `${what}\n${t('放行不改「权限与设置」。')}` }))
}

/**
 * Agent 的权限（设计文档 6）：你在网页上的操作不受这个限制。
 * 不经过 runOp 的写操作（撤回保存 / 删除，safety/backup.ts）也调它，和同样会写盘的操作走同一档设置。
 */
export async function checkPerms(
  ctx: OpCtx,
  op: string,
  kind: Kind,
  args: Record<string, unknown>,
  /** 卡上写要做什么；撤回这类 op 本身说不清动哪些文件的，由调用方写清 */
  what = describe(op, args),
) {
  if (ctx.actor.kind !== 'agent') return
  const { runtime, asset, struct, python } = ctx.project.perms
  if (kind === 'runtime') {
    if (runtime === 'read')
      return readOnlyAsk(ctx, 'readonly:runtime', t('「权限与设置」里 Agent 对运行时是只读，这次放行吗'), what)
    // 任意 Lua 代码能做的事没有边界：不管权限设成什么，Agent 执行都先请你确认（用户 2026-11-10 定）；
    // 卡上可选「本对话不再询问」，之后这个对话里执行 Lua 不再问（用户 2026-11-25）
    // 例外：你在 Lua 页批准过的片段（代码没改过）按「运行时」权限走，不再逐次确认（设计稿四.4）
    const approved = op === 'lua.exec' && !!ctx.approvedLua && ctx.approvedLua === args.code
    if (op === 'lua.exec' && !approved)
      await ask(ctx, withGrant('lua-exec', { title: t('Agent 要在 UE 里执行 Lua 代码'), detail: what }))
    else if (runtime === 'ask')
      await ask(ctx, withGrant('runtime-write', { title: t('Agent 要改正在运行的 UE'), detail: what }))
  } else if (kind === 'asset') {
    if (asset === 'read')
      return readOnlyAsk(ctx, 'readonly:asset', t('「权限与设置」里 Agent 对资源是只读，这次放行吗'), what)
  } else if (kind === 'struct') {
    if (struct === 'read')
      return readOnlyAsk(ctx, 'readonly:struct', t('「权限与设置」里没有允许 Agent 新建、复制、改名，这次放行吗'), what)
    if (struct === 'ask')
      await ask(
        ctx,
        op.startsWith('editor.')
          ? withGrant('editor-level', { title: t('Agent 要改编辑器里打开的关卡'), detail: what })
          : withGrant('struct', { title: t('Agent 要新建 / 复制 / 改名 UE 资源'), detail: what }),
      )
  } else if (kind === 'delete') {
    if (struct === 'read')
      return readOnlyAsk(ctx, 'readonly:delete', t('「权限与设置」里没有允许 Agent 删除资源，这次放行吗'), what)
    // 删除跟结构性操作同一档：设成「允许，不用问我」就不再确认（用户 2026-11-19 定）
    if (struct === 'ask') await ask(ctx, withGrant('delete', { title: t('Agent 要删除 UE 资源'), detail: what }))
  } else if (kind === 'python') {
    if (python === 'read')
      return readOnlyAsk(ctx, 'readonly:python', t('「权限与设置」里没有打开「执行 Python」，这次放行吗'), what)
    if (python === 'ask')
      await ask(ctx, withGrant('python', { title: t('Agent 要在 UE 编辑器里执行 Python'), detail: what }))
  } else if (kind === 'save') {
    if (asset === 'read')
      return readOnlyAsk(ctx, 'readonly:save', t('「权限与设置」里 Agent 对资源是只读，要保存，这次放行吗'), what)
    if (asset === 'ask')
      await ask(ctx, withGrant('save', { title: t('Agent 要保存 UE 资源（P4 项目会先签出）'), detail: what }))
  }
}
