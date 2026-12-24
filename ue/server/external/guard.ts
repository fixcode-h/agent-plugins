import { ask } from '../ask.ts'
import { describe } from '../op-describe.ts'
import type { OpCtx } from '../ops.ts'
import { commandsIn } from '../safety/danger.ts'
import { t } from '../util.ts'
import { opPerm, type UePerm } from './perms.ts'

const TITLES: Partial<Record<UePerm, () => string>> = {
  python: () => t('Agent 要执行 Python 或编辑器函数库里的函数'),
  destroy: () => t('Agent 要删除 UE 资源'),
}

/**
 * 面板外的 Agent 的第二道（ops.ts 的 runOp 里，发给 UE 之前）：开头是按工具参数算的权限行，宏里的一步、
 * 自定义 GM 展开出来的调用在参数上看不见，这里按真正要发的操作再对一次。开头问过同一行的，面板直接放过，不会弹两遍
 */
export async function guardOutside(ctx: OpCtx, op: string, args: Record<string, unknown>) {
  if (!ctx.origin || ctx.internalConsole) return
  const perm = opPerm(op, args)
  if (!perm) return
  await ask(ctx, {
    title: TITLES[perm]?.() ?? t('Agent 要执行控制台命令、GM 或 Lua'),
    // 命令放第一行：GameTest 的一步光看「obj.call」不知道要跑什么
    detail: [...new Set([...commandsIn(op, args), describe(op, args)])].filter(Boolean).join('\n'),
    rule: `outside:${perm}`,
    perm,
  })
}
