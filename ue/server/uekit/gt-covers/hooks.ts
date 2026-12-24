import type { HookInput, HookOutput } from '../../../../sdk/server.ts'
import type { CoverHit } from './find.ts'
import { isChildTask, isParentTask } from '../gt-parent.ts'
import { noteReview, notePending, pendingOf, settled } from './state.ts'

/**
 * 有回归脚本就用脚本验证（碰杯 SHIPPING 宏对话复盘 V5/V7/V8，用户 2026-12-01）：
 * 那次 Agent 改了碰杯的 C++ / Lua，明明有 regression/碰杯 的完整脚本，却用 ue_lua 手搓调接口、自己判断「通过」。
 * 但脚本不默认跑（用户 2026-12-05：「GameTest 测试脚本只有用户明确要求跑才跑，子对话不再默认跑」）。
 * 改完默认也不问（用户 2026-12-09：「默认不再询问是不是跑 GameTest 脚本」）：插件参数 gtAskAfterChange 默认 off，
 * 不拦收尾、不让 Agent 调 run 去弹卡，只让它在回复里提一句有哪份脚本；开成 ask 才在收尾前问一次（子对话等评审修完，
 * HookInput.review 是 settled）。
 * 只认脚本 covers 写明的覆盖（用户 2026-12-09：「问题是这个根本和当前修改无关的测试脚本」——示例脚本 ForgeSample
 * 没写 covers，按 assetforge 标签猜中了改 AssetForge 的需求）：按 tags 猜的只在 look what=covers 里给 Agent 参考，不拿来提醒和问。
 * 清单 hooks 里的四个钩子交到这里：
 * - gt-covers-edit（tool.after，改文件）：改到被回归脚本 covers 的文件时说一句有哪份脚本、用户要时怎么跑；
 * - gt-covers-lua（tool.before）：有覆盖脚本时，ue_lua 第一次调非只读的函数（触发业务）拦一次，说明验证功能用脚本，再调一次就放行（用户可能确实要手动试）；
 * - gt-covers-ask（tool.before）：子对话评审没修完就要跑 GameTest 时拦下；询问开着时，评审修完、要 submit_merge 时有没问过的覆盖脚本，拦一次让它调 run 弹卡问用户；
 * - gt-covers-end（turn.beforeEnd）：询问开着时，改了覆盖文件、还没问过用户就要结束这一轮时拦一次，让它调 run 弹卡问（子对话等评审修完才问）。
 * 找脚本要读磁盘（项目根、场景根），所以 find 由调用方注入（index.ts 接 projectForRun + scenarioRoot），
 * 询问开关也由调用方传（wire.ts 读插件参数），这里只管判断，单测不拉面板模块
 */
export const COVERS_HOOKS = ['gt-covers-edit', 'gt-covers-lua', 'gt-covers-ask', 'gt-covers-end']

export type FindCovers = (input: HookInput, files: string[]) => Promise<CoverHit[]>

/** 改文件工具这次改了哪些文件：点名的参数、补丁头里的路径 */
export function editedFiles(input: HookInput): string[] {
  const tool = input.tool
  if (!tool || tool.kind !== 'edit') return []
  const v = tool.input ?? {}
  const out = new Set<string>()
  for (const k of ['file_path', 'filePath', 'path', 'target_file', 'notebook_path'])
    if (typeof v[k] === 'string' && v[k]) out.add(v[k] as string)
  for (const x of Object.values(v))
    if (typeof x === 'string') for (const m of x.matchAll(/^\*\*\* (?:Add|Update) File: (.+)$/gm)) out.add(m[1].trim())
  return [...out]
}

const runLine = (h: CoverHit) =>
  `ue_gametest action=run scenario=${h.scenario}${h.by === 'tags' ? `（按标签「${h.match}」猜的）` : ''}`

export async function coversAfterEdit(
  input: HookInput,
  find: FindCovers,
  ask = false,
): Promise<HookOutput | undefined> {
  if (input.tool?.result?.failed) return undefined
  const files = editedFiles(input)
  if (!files.length) return undefined
  // 按 tags 猜的不提醒：猜错了就是每个需求都被拉去问一份不相干的脚本（用户 2026-12-09）
  const hits = (await find(input, files)).filter((h) => h.by === 'covers')
  const fresh = notePending(input.task.id, input.project.id, hits)
  if (!fresh.length) return undefined
  const list = fresh.slice(0, 3).map(runLine).join('；')
  const head = `改到的 ${fresh[0].files[0]} 有回归脚本覆盖：${list}。`
  const noLua = '不要用 ue_lua 自己调接口、看返回值判断通过'
  // 父对话不跑 GameTest（uekit/gt-parent.ts），也不主动派人跑：用户要求时才交给子对话
  if (isParentTask(input.task))
    return {
      context: `${head}GameTest 只在用户明确要求时才跑，你是父对话也不在这里跑：用户要跑时交给子对话（send_to_conversation / create_conversation）；${noLua}`,
    }
  if (!ask)
    return {
      context:
        `${head}GameTest 只在用户明确要求时才跑（用户定）：用户这一轮没要你在游戏里验证，就不要跑、也不要调 ue_gametest action=run 去问，验证到编译 / 检查通过为止；` +
        `收尾回复里写一句「改到的代码有回归脚本 ${fresh[0].scenario}，要在游戏里验证就说一声」。${noLua}`,
    }
  if (isChildTask(input.task, input.review))
    return {
      context:
        `${head}子对话不默认跑 GameTest（用户定）：现在不要跑，先照常收尾流程——编译 / 检查、派评审、修完评审意见、把评审步骤标完成；` +
        `之后面板会提醒你调一次 ue_gametest action=run，工具弹卡问用户要不要跑。${noLua}`,
    }
  return {
    context:
      `${head}GameTest 只在用户同意时才跑：改完（编译 / reload 之后）收尾前调一次 ue_gametest action=run，工具会弹卡问用户要不要跑；用户同意就 job 等结果，report.succeeded 为 true 才算通过。` +
      `${noLua}。脚本跑挂了先看 report 的失败步骤，是脚本过时就改脚本（edit），不绕开`,
  }
}

/** 只读的函数名：取值、判断、打印。别的（Open、Start、Add、Set…）都算触发业务 */
const READ_FN = /^(get|is|has|can|find|check|print|dump|log|to|tostring|type|pairs|ipairs|require|format)/i

/** 这段 Lua 里调了哪些函数名 */
export function calledFns(code: string): string[] {
  return [...code.matchAll(/([A-Za-z_]\w*)\s*\(/g)]
    .map((m) => m[1])
    .filter((n) => !/^(function|if|and|or|not|return|local)$/.test(n))
}

const isLuaTool = (name = '') => /(^|_)ue_lua$/.test(name)

/** 这次 ue_lua 有没有调非只读的函数（开界面、发协议、改数据）：只取值、打印的不算在手搓验证 */
export function touchesGame(a: Record<string, unknown>): boolean {
  const action = typeof a.action === 'string' && a.action ? a.action : 'exec'
  const fns =
    action === 'exec' && typeof a.code === 'string'
      ? calledFns(a.code)
      : action === 'call' && typeof a.lua === 'string'
        ? [a.lua.split(/[.:]/).pop() ?? '']
        : []
  return fns.some((f) => !!f && !READ_FN.test(f))
}

export function coversBeforeLua(input: HookInput): HookOutput | undefined {
  const tool = input.tool
  if (!tool || !isLuaTool(tool.name)) return undefined
  const p = pendingOf(input.task.id)
  if (!p || p.luaReminded || settled(input.task.id)) return undefined
  if (!touchesGame(tool.input ?? {})) return undefined
  p.luaReminded = true
  const list = [...p.scenarios.values()].slice(0, 3).map(runLine).join('；')
  if (isParentTask(input.task))
    return {
      deny: true,
      reason:
        `这次改的代码有回归脚本覆盖（${list}），父对话不跑测试：不要用 ue_lua 调业务接口手动验证，用户要验证时交给子对话跑这份脚本。` +
        '只是排查某个值就照原样再调一次，这次只提醒一回',
    }
  return {
    deny: true,
    reason:
      `这次改的代码有回归脚本覆盖（${list}），在游戏里验证功能用这份脚本（用户要求时才跑），不要用 ue_lua 调业务接口手动验证。` +
      '只是排查某个值（脚本失败后看现场）就照原样再调一次，这次只提醒一回',
  }
}

const isGameTestRun = (tool: HookInput['tool']) =>
  !!tool && /(^|_)ue_gametest$/.test(tool.name) && ['run', 'step'].includes(String(tool.input?.action ?? ''))

/** 让 Agent 调一次 run 去问用户：每个对话只问一次，用户不同意就照常收尾；询问关着时不问 */
function askText(input: HookInput, then: string, ask: boolean): string | undefined {
  if (!ask) return undefined
  const p = pendingOf(input.task.id)
  if (!p || p.asked || settled(input.task.id)) return undefined
  p.asked = true
  const list = [...p.scenarios.values()].slice(0, 3).map(runLine).join('；')
  const files = [...p.files].slice(0, 3).join('、')
  const head = isChildTask(input.task, input.review) ? '评审已经做完、意见也处理完了。' : ''
  return (
    `${head}改过的 ${files} 有回归脚本覆盖：${list}。跑不跑由用户定：现在调用一次这条 ue_gametest action=run，工具会弹卡问用户要不要跑——` +
    `还在等编译结果就先收尾等它，编译过了再调；用户同意就 job 等结果，report.succeeded 为 true 才算通过，没过就修好再跑；用户不同意（工具返回「用户没同意」）就不跑，在回复里写一句有这份脚本没跑，${then}。` +
    '编辑器没开、跑不了也照实写明（只提醒这一次）'
  )
}

/**
 * tool.before：子对话评审没修完前不跑 GameTest；询问开着时，评审修完、要 submit_merge 时先问一次用户要不要跑覆盖脚本。
 * 拦下的都能经 request_override 请用户放行（面板对插件钩子的拒绝统一给放行通道）：用户这一轮明确要求现在就跑时用它
 */
export function coversBeforeAsk(input: HookInput, ask = false): HookOutput | undefined {
  noteReview(input.task.id, input.review)
  if (isParentTask(input.task) || !isChildTask(input.task, input.review)) return undefined
  const tool = input.tool
  if (isGameTestRun(tool) && input.review === 'pending')
    return {
      deny: true,
      reason:
        '子对话不默认跑 GameTest（用户定：只有用户明确要求才跑，而且要等代码改完、评审做完、评审意见修完）。现在评审还没做完，或评审意见还没处理完（计划里评审那一步没标完成）：' +
        '用户没要求跑就不要跑，照收尾流程派评审、按意见修完。用户这一轮明确要你现在就跑的话，调用面板工具 request_override 请用户放行后再重试；不要换 ue_lua、ue_gm 绕过去验证',
    }
  if (tool?.panel === 'submit_merge' && input.review !== 'pending') {
    const reason = askText(input, '再调用 submit_merge', ask)
    if (reason) return { deny: true, reason }
  }
  return undefined
}

export function coversBeforeEnd(input: HookInput, ask = false): HookOutput | undefined {
  noteReview(input.task.id, input.review)
  // 父对话不跑 GameTest，没跑脚本是应该的，不拦它收尾（改文件时已经提醒过用户要跑时交给子对话）
  if (isParentTask(input.task)) return undefined
  // 子对话评审没修完不问：收尾流程还没走完，评审修完之后（submit_merge 前或这一轮结束前）再问
  if (isChildTask(input.task, input.review) && input.review === 'pending') return undefined
  const reason = askText(input, '照常收尾', ask)
  return reason ? { block: true, reason } : undefined
}
