import { wildcard } from '@panel/shared/text-match/index'

/**
 * 「危险命令先确认」认哪些：控制台命令之外，GM、ue_call 调引擎函数库也能执行同样的命令（体检 RT-07），一起认。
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

/** 一行里用竖线、分号外的换行串起来的每一条：UE 会逐条执行，只看开头会漏掉后面的 */
export function commandParts(command: string): string[] {
  return command
    .split(/[|\r\n]/)
    .map((s) => s.trim().replace(/\s+/g, ' '))
    .filter(Boolean)
}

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

/** 控制台里跑 Python（py、pyexec）：和 ue_python 一样能做任何事，按 Python 的权限走 */
export const runsPython = (command: string) =>
  commandParts(command).some((p) => /^["']?(py|pyexec|python)(\s|$)/i.test(p))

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
/** 参数里带一条控制台命令的函数：KismetSystemLibrary、PlayerController 等 */
const COMMAND_FUNCTIONS = [
  'executeconsolecommand',
  'consolecommand',
  'sendtoconsole',
  'executeconsolecommandwithoutput',
]

function commandArg(args: unknown): string {
  if (typeof args === 'string') return args
  const values = Array.isArray(args) ? args : args && typeof args === 'object' ? Object.values(args) : []
  // 不管参数叫什么、排第几个：是字符串就都看一遍
  return values.filter((v) => typeof v === 'string').join('\n')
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
  if (op === 'gm.run') {
    const rest = Array.isArray(args.args) ? args.args.map(String) : []
    return cmd([String(args.name ?? ''), ...rest].join(' ').trim())
  }
  if (op !== 'call' && op !== 'editor.call') return undefined
  const items = Array.isArray(args.items) ? (args.items as Record<string, unknown>[]) : [{}]
  for (const item of items) {
    const one = { ...args, ...item }
    const fn = String(one.function ?? '')
      .toLowerCase()
      .replace(/_/g, '')
    if (DANGER_FUNCTIONS.includes(fn))
      return { what: `${one.class ?? one.path ?? ''}.${one.function}`, rule: String(one.function) }
    if (COMMAND_FUNCTIONS.includes(fn)) {
      const hit = cmd(commandArg(one.args))
      if (hit) return hit
    }
  }
  return undefined
}
