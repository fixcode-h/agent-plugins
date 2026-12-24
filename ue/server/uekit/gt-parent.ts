import type { PluginRun } from '../../../sdk/server.ts'

/**
 * 父对话不跑 GameTest，交给子对话跑（用户 2026-12-03 定「这个不应该能在父对话中跑，让子对话跑」，
 * 推翻 2026-12-02 的「子任务不跑、只主对话跑」）：父对话负责统筹，跑测试要等编辑器 / PIE、读报告、按失败改脚本或代码，
 * 这些都是改代码那个子对话的活，结论由子对话合回时带上来。
 * 工作流和它的节点、子对话（和它派的子任务）、Bug / 分析对话都能跑；只拦项目里的顶层对话和它派的子任务（kind=parent）。
 * 全能对话除外（用户 2026-12-24 定）：它什么都自己做，代码就是它自己改的，再开一个子对话只为跑测试是多绕一圈。
 * 仍然只在用户明确要求时才跑，照样先过授权卡（self-test-gate.ts）
 * 要拦的调用登记在 PARENT_DENIED_OPS（接口 + 注册表），新的「跑测试」入口往里加一行
 */

export interface DeniedOp {
  tool: string
  actions: string[]
}

export const PARENT_DENIED_OPS: DeniedOp[] = [{ tool: 'ue_gametest', actions: ['run', 'step'] }]

/** 面板的父对话模式名（PluginRun.parentMode），全能对话是这个 */
const SOLO = 'solo'

/**
 * 这一轮是不是要把测试交出去的父对话：看面板给的 kind 和父对话模式，不拿 mode、parentTaskId 自己拼。
 * 没有 parentMode 的照旧全算父对话：旧面板分不出全能对话；新面板上是父对话派的子任务、不能开子对话的角色
 */
export const isParentRun = (run: Pick<PluginRun, 'kind' | 'parentMode'>) =>
  run.kind === 'parent' && run.parentMode !== SOLO

export const parentDenied = (tool: string, a: Record<string, unknown>) =>
  PARENT_DENIED_OPS.some((o) => o.tool === tool && o.actions.includes(String(a.action ?? '')))

/**
 * 钩子的输入只有「有没有父对话」（Bug、AI 分析这类顶层对话也算没有），分不出是不是父对话：
 * 挂工具时按 kind 记下每个对话是不是父对话，钩子按它判断；没记过的（面板刚重启、还没挂过工具）退回看有没有父对话
 */
const parentTasks = new Map<string, boolean>()
/** 同一时机记下是不是子对话（kind=child）：子对话的 GameTest 要等评审修完（gt-covers/ask.ts） */
const childTasks = new Map<string, boolean>()

export function noteRunKind(run: Pick<PluginRun, 'taskId' | 'kind' | 'parentMode' | 'conversation'>) {
  // 派出的子任务和对话本身是同一个 taskId、却没有 parentMode：记了会把全能对话盖成要交出去的父对话
  if (!run.taskId || run.conversation === false) return
  parentTasks.set(run.taskId, isParentRun(run))
  childTasks.set(run.taskId, run.kind === 'child')
  // 只记最近的一批，长时间运行的面板不无限涨
  if (parentTasks.size > 500) parentTasks.delete(parentTasks.keys().next().value as string)
  if (childTasks.size > 500) childTasks.delete(childTasks.keys().next().value as string)
}

export const isParentTask = (task: { id: string; parent: boolean }) => parentTasks.get(task.id) ?? task.parent

/** 钩子里判断是不是子对话：记过的按 kind，没记过的看面板给不给评审进度（只有子对话有 review） */
export const isChildTask = (task: { id: string }, review?: string) => childTasks.get(task.id) ?? !!review

/** 拒绝时交回给 Agent 的说明：说清交给谁跑，别换工具绕过去 */
export const PARENT_DENY_TEXT =
  '父对话不跑 GameTest（用户定：测试交给子对话跑）。不要换 ue_lua、ue_gm、ue_console 在父对话里做同样的验证。' +
  '改这块代码的子对话还在：用 send_to_conversation 让它跑（写明 ue_gametest action=run scenario=… 和要看的结果）；' +
  '没有就用 create_conversation 开一个子对话专门跑测试、按失败改。可以先用 ue_gametest action=look what=covers changed=[改过的文件] 找出该跑哪份脚本，一起交过去。'

/** 父对话开头的工具说明多一行：一开始就知道测试交给子对话，不用等被拒 */
export const PARENT_HINT =
  '- 你是父对话：GameTest 不在这里跑（ue_gametest run / step 会被拒），交给子对话跑——改这块代码的子对话还在就 send_to_conversation 让它跑，没有就 create_conversation 开一个；look、validate 可以在这里做，用来找出该跑哪份脚本写进交代里。'

/** 老的全能对话续接时的更正：0.94.2 以前它开头拿到的是 PARENT_HINT，历史里还写着「交给子对话跑」 */
export const SOLO_NOTE =
  '（UE 插件更新：你这个对话现在可以自己跑 GameTest。前面说的「GameTest 不在这里跑、交给子对话」作废；仍然只在用户明确要求在游戏里验证时才跑，没要求不跑也不问。）'

const soloTold = new Set<string>()

/**
 * 这一轮要不要带更正：续接的全能对话带一次，新开的开头说明本来就是对的、记下就不用再说。
 * 插件重启后会再带一次，只是一句话，不值得为它存盘。老对话都收尾之后这一段可以删
 */
export function soloNote(
  run: Pick<PluginRun, 'taskId' | 'kind' | 'parentMode' | 'conversation' | 'resume'>,
): string | undefined {
  if (!run.taskId || run.conversation === false || run.kind !== 'parent' || run.parentMode !== SOLO) return undefined
  if (soloTold.has(run.taskId)) return undefined
  soloTold.add(run.taskId)
  if (soloTold.size > 500) soloTold.delete(soloTold.keys().next().value as string)
  return run.resume ? SOLO_NOTE : undefined
}
