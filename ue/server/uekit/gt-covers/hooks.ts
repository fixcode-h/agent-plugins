import type { HookInput, HookOutput } from '../../../../sdk/server.ts'
import type { CoverHit } from './find.ts'
import { isParentTask } from '../gt-parent.ts'
import { notePending, pendingOf, settled } from './state.ts'

/**
 * 有回归脚本就用脚本验证（碰杯 SHIPPING 宏对话复盘 V5/V7/V8，用户 2026-12-01）：
 * 那次 Agent 改了碰杯的 C++ / Lua，明明有 regression/碰杯 的完整脚本，却用 ue_lua 手搓调接口、自己判断「通过」。
 * 清单 hooks 里的三个钩子交到这里：
 * - gt-covers-edit（tool.after，改文件）：改到被回归脚本 covers 的文件时补一句「改完跑哪份脚本」；
 * - gt-covers-lua（tool.before）：有待跑的覆盖脚本时，ue_lua 第一次调非只读的函数（触发业务）拦一次，说明该跑脚本，再调一次就放行（用户可能确实要手动试）；
 * - gt-covers-end（turn.beforeEnd）：改了覆盖文件、之后没跑通过覆盖脚本就要结束这一轮时拦一次。
 * 找脚本要读磁盘（项目根、场景根），所以 find 由调用方注入（index.ts 接 projectForRun + scenarioRoot），这里只管判断，单测不拉面板模块
 */
export const COVERS_HOOKS = ['gt-covers-edit', 'gt-covers-lua', 'gt-covers-end']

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

export async function coversAfterEdit(input: HookInput, find: FindCovers): Promise<HookOutput | undefined> {
  if (input.tool?.result?.failed) return undefined
  const files = editedFiles(input)
  if (!files.length) return undefined
  const hits = await find(input, files)
  const fresh = notePending(input.task.id, input.project.id, hits)
  if (!fresh.length) return undefined
  const list = fresh.slice(0, 3).map(runLine).join('；')
  // 父对话不跑 GameTest（uekit/gt-parent.ts）：只提醒交给子对话时写明跑哪份
  if (isParentTask(input.task))
    return {
      context: `改到的 ${fresh[0].files[0]} 有回归脚本覆盖：${list}。你是父对话，不在这里跑 GameTest：交给子对话跑这份脚本（改这块的子对话还在就 send_to_conversation，没有就 create_conversation）；不要用 ue_lua 自己调接口判断通过`,
    }
  return {
    context:
      `改到的 ${fresh[0].files[0]} 有回归脚本覆盖：${list}。改完（编译 / reload 之后）用它验证，job 等结果，report.succeeded 为 true 才算通过；` +
      '不要用 ue_lua 自己调接口、看返回值判断通过。脚本跑挂了先看 report 的失败步骤，是脚本过时就改脚本（edit），不绕开',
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

export function coversBeforeLua(input: HookInput): HookOutput | undefined {
  const tool = input.tool
  if (!tool || !isLuaTool(tool.name)) return undefined
  const p = pendingOf(input.task.id)
  if (!p || p.luaReminded || settled(input.task.id)) return undefined
  const a = tool.input ?? {}
  const action = typeof a.action === 'string' && a.action ? a.action : 'exec'
  const fns =
    action === 'exec' && typeof a.code === 'string'
      ? calledFns(a.code)
      : action === 'call' && typeof a.lua === 'string'
        ? [a.lua.split(/[.:]/).pop() ?? '']
        : []
  if (!fns.some((f) => f && !READ_FN.test(f))) return undefined
  p.luaReminded = true
  const list = [...p.scenarios.values()].slice(0, 3).map(runLine).join('；')
  if (isParentTask(input.task))
    return {
      deny: true,
      reason:
        `这次改的代码有回归脚本覆盖（${list}），父对话不跑测试：不要用 ue_lua 调业务接口手动验证，交给子对话跑这份脚本。` +
        '只是排查某个值就照原样再调一次，这次只提醒一回',
    }
  return {
    deny: true,
    reason:
      `这次改的代码有回归脚本覆盖，验证功能先跑脚本：${list}，不要用 ue_lua 调业务接口手动验证。` +
      '只是排查某个值（脚本失败后看现场）就照原样再调一次，这次只提醒一回',
  }
}

export function coversBeforeEnd(input: HookInput): HookOutput | undefined {
  // 父对话不跑 GameTest，没跑脚本是应该的，不拦它收尾（改文件时已经提醒过交给子对话跑）
  if (isParentTask(input.task)) return undefined
  const p = pendingOf(input.task.id)
  if (!p || p.endBlocked || settled(input.task.id)) return undefined
  p.endBlocked = true
  const list = [...p.scenarios.values()].slice(0, 3).map(runLine).join('；')
  const files = [...p.files].slice(0, 3).join('、')
  return {
    block: true,
    reason:
      `改过的 ${files} 有回归脚本覆盖，但改完之后还没跑通过：${list}。跑一遍，report.succeeded 为 true 再收尾；` +
      '编辑器没开、跑不了就在回复里写明没跑、原因和该跑哪份脚本（只拦这一次）',
  }
}
