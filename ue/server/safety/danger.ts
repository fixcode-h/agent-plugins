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

/** 真正要跑的那条：引号包着整条、开头多个空格都照样会执行；defer 是排到这一帧末尾再跑后面那条 */
const bare = (part: string) =>
  part
    .replace(/^(?:["'\s]+|defer(?=[\s"']))+/i, '')
    .replace(/["']+$/, '')
    .trim()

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
    const cmd = bare(part)
    const hit = rules.find((p) => wildcard(cmd, p) || wildcard(cmd.split(' ')[0], p))
    if (hit) return hit
  }
  return undefined
}

/** 控制台里跑 Python（py、pyexec）：和 ue_python 一样能做任何事，按 Python 的权限走 */
export const runsPython = (command: string) =>
  commandParts(command).some((p) => /^(py|pyexec|python)(\s|$)/i.test(bare(p)))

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
export const COMMAND_FUNCTIONS = [
  'executeconsolecommand',
  'consolecommand',
  'sendtoconsole',
  'executeconsolecommandwithoutput',
]

/**
 * 换一个函数照样是执行 Python、删资源的（引擎自带的 PythonScriptLibrary、EditorAssetLibrary / EditorAssetSubsystem）：
 * 拿到这些类的对象、或者在 Lua 里经 UE.<类> 都调得到，不只 ue_call 的 class 那一种写法。只列引擎自带的名字
 */
const PYTHON_FUNCTIONS = ['executepythoncommand', 'executepythoncommandex', 'executepythonscript']
const DELETE_FUNCTIONS = ['deleteasset', 'deleteloadedasset', 'deleteloadedassets', 'deletedirectory']

/** 函数名统一成上面几张表的写法；Lua 里是一整条路径（UE.UKismetSystemLibrary.ExecuteConsoleCommand），只看最后一段 */
const fnKey = (fn: unknown) =>
  String(fn ?? '')
    .split(/[.:]/)
    .pop()!
    .trim()
    .toLowerCase()
    .replace(/_/g, '')

/** 调这个函数会在控制台里跑的命令；不是这类函数回 undefined */
export const commandOf = (fn: unknown, args: unknown): string | undefined =>
  COMMAND_FUNCTIONS.includes(fnKey(fn)) ? commandArg(args) : undefined

/** 只看函数名就知道等于执行 Python、删资源的；别的回 undefined */
export function functionDoes(fn: unknown): 'python' | 'destroy' | undefined {
  const key = fnKey(fn)
  if (PYTHON_FUNCTIONS.includes(key)) return 'python'
  return DELETE_FUNCTIONS.includes(key) ? 'destroy' : undefined
}

const obj = (v: unknown) => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {})

/** GM 是「名字 + 参数」拼成一条命令交给 UE 执行的 */
export const gmCommand = (args: Record<string, unknown>) =>
  [String(args.name ?? ''), ...(Array.isArray(args.args) ? args.args.map(String) : [])].join(' ').trim()

/**
 * 这次操作会让 UE 在控制台里跑哪些命令：控制台、GM 之外，调引擎函数（ue_call、Lua、GameTest 的一步）也跑得了同样的命令。
 * 面板外的 Agent 按它归权限行（external/perms.ts）
 */
export function commandsIn(op: string, args: Record<string, unknown>): string[] {
  if (op === 'console') return [String(args.command ?? '').trim()]
  if (op === 'gm.run') return [gmCommand(args)]
  if (op === 'lua.call') {
    const keys = Array.isArray(args.keys) ? args.keys : []
    return [commandOf(keys.at(-1), args.args)].filter((x) => x !== undefined)
  }
  if (op === 'gt.step') {
    const step = obj(args.step ?? args)
    return [commandOf(step.function, step.args)].filter((x) => x !== undefined)
  }
  if (op !== 'call' && op !== 'editor.call') return []
  const items = Array.isArray(args.items) ? (args.items as Record<string, unknown>[]) : [{}]
  return items
    .map((item) => commandOf(item.function ?? args.function, item.args ?? args.args))
    .filter((x) => x !== undefined)
}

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
  if (op === 'gm.run') return cmd(gmCommand(args))
  // Lua、GameTest 的一步里调 ExecuteConsoleCommand 也是在跑命令
  if (op === 'lua.call' || op === 'gt.step')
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
