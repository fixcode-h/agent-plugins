import type { McpCallContext, PluginRun } from '../../../sdk/server.ts'

/**
 * 子任务不跑 GameTest（用户 2026-12-02 定「就是要子任务不允许跑测试」）：在游戏里跑测试会操作同一个编辑器 / PIE，
 * 几个子任务各跑各的会互相抢；测试统一交回主对话（父对话）跑，子任务只改代码、写脚本、validate、look 找该跑哪份脚本。
 * 工作流和它的节点不算子任务：「UE 游戏内测试」工作流本来就是用来跑测试的。
 * 要拦的调用登记在 CHILD_DENIED_OPS（接口 + 注册表），新的「跑测试」入口往里加一行
 */

export interface ChildDeniedOp {
  tool: string
  actions: string[]
}

export const CHILD_DENIED_OPS: ChildDeniedOp[] = [{ tool: 'ue_gametest', actions: ['run', 'step'] }]

/** 这一轮是不是子任务：新面板看 kind（子对话、挂在父对话下的 Bug / 分析），旧面板没有 kind 时看 parentTaskId */
export function isChildRun(run: Pick<PluginRun, 'kind' | 'parentTaskId' | 'mode'>): boolean {
  if (!run.parentTaskId) return false
  if (run.kind) return run.kind !== 'workflow' && run.kind !== 'flow-run'
  return run.mode !== 'workflow'
}

export const childDenied = (tool: string, a: Record<string, unknown>) =>
  CHILD_DENIED_OPS.some((o) => o.tool === tool && o.actions.includes(String(a.action ?? '')))

/** 拒绝时交回给 Agent 的说明：说清该怎么交回，别换工具绕过去 */
export const CHILD_DENY_TEXT =
  '子任务不跑 GameTest（用户定：测试只在主对话跑）。不要换 ue_lua、ue_gm、ue_console 去做同样的验证；' +
  '可以继续写或改脚本（edit）、validate，用 ue_gametest action=look what=covers changed=[改过的文件] 找出该跑的脚本，' +
  '交回主对话时写明「请主对话跑：ue_gametest action=run scenario=…」和要看的结果。'

/**
 * 子任务要跑场景文件：面板支持转交（插件接口 22 的 ctx.askParent）时直接交给主对话跑，不让 Agent 自己写「请主对话跑」。
 * 主对话跑完，面板按 scenario 把结论作为一条工具结果交回这个子任务（verified.scenario，gt-verdict.ts）。
 * 旧面板、没写 scenario（临时步骤、批量）时返回 undefined，照旧按 CHILD_DENY_TEXT 拒
 */
export async function childHandoff(
  a: Record<string, unknown>,
  ctx: Pick<McpCallContext, 'askParent'>,
): Promise<{ text: string; isError: boolean } | undefined> {
  const scenario = typeof a.scenario === 'string' ? a.scenario.trim() : ''
  if (a.action !== 'run' || !scenario || !ctx.askParent) return undefined
  const expect = a.expect === 'red' || a.expect === 'green' ? a.expect : undefined
  const why = typeof a.why === 'string' ? a.why.trim() : ''
  const want = expect === 'red' ? '改前应当失败' : expect === 'green' ? '改后应当通过' : ''
  const text = [
    `请在主对话跑：ue_gametest action=run scenario=${scenario}${a.params ? ` params=${JSON.stringify(a.params)}` : ''}`,
    want && `期望：${want}`,
    why && `为了证明：${why}`,
  ]
    .filter(Boolean)
    .join('\n')
  const r = await ctx.askParent({ text, scenario, ...(expect && { expect }), ...(why && { why }) })
  return {
    text: r.ok
      ? `子任务不跑 GameTest，已交给主对话跑 ${scenario}。${r.info}`
      : `${CHILD_DENY_TEXT}\n（转交主对话没成：${r.info}）`,
    isError: !r.ok,
  }
}

/** 子任务开头的工具说明多一行：一开始就知道测试交回主对话，不用等被拒 */
export const CHILD_HINT =
  '- 你是子任务：GameTest 只在主对话跑（ue_gametest step 会被拒；run 场景文件时面板直接交给主对话跑，带上 expect=red/green 和 why，跑完结论作为一条工具结果回到你的对话，引用它写自证）。要在游戏里验证时用 look what=covers 找好或写好脚本、validate 再 run。'
