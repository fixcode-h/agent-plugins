import { wildcard } from '@panel/shared/text-match/index'
import { commandOf, commandParts, fnKey, gmCommand } from './commands.ts'
import { stepCommands } from './gt-steps.ts'

/**
 * 「危险命令先确认」认哪些：控制台命令之外，GM、ue_call 调引擎函数库也能执行同样的命令（体检 RT-07），一起认（commands.ts）。
 * 纯函数，单测直接跑；弹不弹卡在 ops.ts
 */

/** 设置「危险命令」的默认值（plugin.json 同一份） */
export const DEFAULT_DANGEROUS =
  'quit, exit, exitnow, debug crash*, debug assert*, debug gpf*, debug ensure*, open *, servertravel *, travel *, restartlevel, disconnect, obj gc*'

/**
 * 不管设置里写了什么都要确认的：会让编辑器退出、崩掉，或把没保存的关卡直接换掉，做了就回不来。
 * 设置里的单子是用户自己定的，删短了也不该让 Agent 不问就把编辑器关了
 */
const ALWAYS = [
  'quit',
  'exit',
  'exitnow',
  'quit_editor',
  'close_slate_mainframe',
  'map load*',
  'map new*',
  'debug crash*',
  'debug assert*',
  'debug gpf*',
  'debug fatal*',
  'debug hang*',
  'debug eatmem*',
  'debug oom*',
]

/** 命中的那条规则；configured 是设置里的单子（逗号或换行分隔，空的用默认） */
export function matchDanger(command: string, configured: string): string | undefined {
  const rules = [
    ...ALWAYS,
    ...(configured || DEFAULT_DANGEROUS)
      .split(/[,\n]/)
      .map((s) => s.trim())
      .filter(Boolean),
  ]
  for (const part of commandParts(command)) {
    // 引号包着整条命令、开头多个空格都照样会执行
    const cmd = part.replace(/^["']+|["']+$/g, '').trim()
    const hit = rules.find((p) => wildcard(cmd, p) || wildcard(cmd.split(' ')[0], p))
    if (hit) return hit
  }
  return undefined
}

/** 名字一样就算：退出编辑器 / 游戏、换掉当前关卡的引擎函数 */
const DANGER_FUNCTIONS = [
  'quitgame',
  'quiteditor',
  'openlevel',
  'openlevelbysoftobjectptr',
  'loadmap',
  'newblankmap',
  'newmapfromtemplate',
  'loadlevel',
  'newlevel',
  'newlevelfromtemplate',
]
/**
 * 这次操作会让 UE 在控制台里跑哪些命令：控制台、GM 之外，调引擎函数（ue_call、Lua）、GameTest 的临时步骤也跑得了同样的命令。
 * 面板外的 Agent 按它归权限行（external/perms.ts）
 */
export function commandsIn(op: string, args: Record<string, unknown>): string[] {
  if (op === 'console') return [String(args.command ?? '').trim()]
  if (op === 'gm.run') return [gmCommand(args)]
  if (op === 'lua.call') {
    const keys = Array.isArray(args.keys) ? args.keys : []
    return [commandOf(keys.at(-1), args.args)].filter((x) => x !== undefined)
  }
  if (op === 'gt.step') return stepCommands(args.step ?? args)
  if (op === 'gt.run') return stepCommands(args.steps)
  if (op !== 'call' && op !== 'editor.call') return []
  const items = Array.isArray(args.items) ? (args.items as Record<string, unknown>[]) : [{}]
  return items
    .map((item) => commandOf(item.function ?? args.function, item.args ?? args.args))
    .filter((x) => x !== undefined)
}

export interface Danger {
  /** 要执行的东西，写进确认卡 */
  what: string
  /** 命中的规则（确认卡按它记「本对话不再询问」） */
  rule: string
}

/** 这次操作里有没有要先确认的命令；批量时逐项看 */
export function dangerIn(op: string, args: Record<string, unknown>, configured: string): Danger | undefined {
  const cmd = (command: string): Danger | undefined => {
    const rule = matchDanger(command, configured)
    return rule ? { what: command, rule } : undefined
  }
  if (op === 'console') return cmd(String(args.command ?? '').trim())
  if (op === 'gm.run') return cmd(gmCommand(args))
  // Lua、GameTest 的临时步骤里调 ExecuteConsoleCommand、写 console 步骤也是在跑命令
  if (op === 'lua.call' || op === 'gt.step' || op === 'gt.run')
    return commandsIn(op, args)
      .map(cmd)
      .find((x) => x)
  if (op !== 'call' && op !== 'editor.call') return undefined
  const items = Array.isArray(args.items) ? (args.items as Record<string, unknown>[]) : [{}]
  for (const item of items) {
    const one = { ...args, ...item }
    const fn = fnKey(one.function)
    if (DANGER_FUNCTIONS.includes(fn))
      return { what: `${one.class ?? one.path ?? ''}.${one.function}`, rule: String(one.function) }
    const command = commandOf(one.function, one.args)
    const hit = command && cmd(command)
    if (hit) return hit
  }
  return undefined
}
