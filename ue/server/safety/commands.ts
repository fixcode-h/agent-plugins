/**
 * 认控制台命令：一行里有几条、是不是 Python、调哪些函数和 GM 等于执行命令。危险命令的确认（danger.ts）、
 * 按 Python 走的权限（op-kind.ts）、面板外的 Agent 归哪一行（external/perms.ts）用同一套。纯函数
 */

/** 一行里用竖线、分号外的换行串起来的每一条：UE 会逐条执行，只看开头会漏掉后面的 */
export function commandParts(command: string): string[] {
  return command
    .split(/[|\r\n]/)
    .map((s) => s.trim().replace(/\s+/g, ' '))
    .filter(Boolean)
}

/** 真正要跑的那条：引号包着整条、开头多个空格都照样会执行；defer 是排到这一帧末尾再跑后面那条 */
export const bare = (part: string) =>
  part
    .replace(/^(?:["'\s]+|defer(?=[\s"']))+/i, '')
    .replace(/["']+$/, '')
    .trim()

/** 控制台里跑 Python（py、pyexec）：和 ue_python 一样能做任何事，按 Python 的权限走 */
export const runsPython = (command: string) =>
  commandParts(command).some((p) => /^(py|pyexec|python)(\s|$)/i.test(bare(p)))

/**
 * 控制台里跑游戏测试：GameTest 插件自己的 `GameTest.Step`（和 ue_gametest 的 step 一样在游戏里点、走），引擎的 `Automation RunTests`（前面可以先跟别的，用分号隔开）。
 * 只在用户明确同意时跑（用户 2026-12-05），不能因为「执行控制台命令」设成了直接做就跟着放行
 */
export const runsGameTest = (command: string) =>
  commandParts(command).some((p) => /^(gametest\.(step|run)|automation\s(.*[\s;])?run)/i.test(bare(p)))

/** 参数里带一条控制台命令的函数：KismetSystemLibrary、PlayerController 等 */
const COMMAND_FUNCTIONS = [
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

/** 函数名统一成上面几张表、danger.ts 的 DANGER_FUNCTIONS 的写法；Lua 里是一整条路径（UE.UKismetSystemLibrary.ExecuteConsoleCommand），只看最后一段 */
export const fnKey = (fn: unknown) =>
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

/** GM 是「名字 + 参数」拼成一条命令交给 UE 执行的 */
export const gmCommand = (args: Record<string, unknown>) =>
  [String(args.name ?? ''), ...(Array.isArray(args.args) ? args.args.map(String) : [])].join(' ').trim()

function commandArg(args: unknown): string {
  if (typeof args === 'string') return args
  const values = Array.isArray(args) ? args : args && typeof args === 'object' ? Object.values(args) : []
  // 不管参数叫什么、排第几个：是字符串就都看一遍
  return values.filter((v) => typeof v === 'string').join('\n')
}
