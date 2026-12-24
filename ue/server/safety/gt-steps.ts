import { commandOf, gmCommand } from './commands.ts'

/**
 * 一段临时 GameTest 步骤（gt.step 的 step、gt.run 的 steps）里带了哪些「等于执行任意东西」的：
 * 控制台命令、Lua 代码、GM。写在测试步骤里和直接用 ue_console、ue_lua 做的是同一件事，权限和危险命令要按同一套认。
 * 场景文件里的不看：跑哪份脚本是用户点名的，脚本内容在项目里看得到。
 * 纯函数，不认识的写法当没有
 */
type Rec = Record<string, unknown>

const isRec = (v: unknown): v is Rec => !!v && typeof v === 'object' && !Array.isArray(v)

/** 引擎按名字找动作和接口时不分大小写 */
const low = (v: unknown) => String(v ?? '').toLowerCase()

/** 块、守护、GM 展开出来的 run 都会再套步骤：见到写着 action 的对象就算一步，以后多一种块也不会漏 */
export function stepsIn(v: unknown): Rec[] {
  if (Array.isArray(v)) return v.flatMap(stepsIn)
  if (!isRec(v)) return []
  return [...(typeof v.action === 'string' ? [v] : []), ...Object.values(v).flatMap(stepsIn)]
}

const strings = (v: unknown): string[] =>
  (isRec(v) ? Object.values(v) : Array.isArray(v) ? v : [v]).filter((x): x is string => typeof x === 'string')

const gmOf = (args: unknown): string => {
  // 接口的参数按名字给，也认按顺序给的数组
  const a = isRec(args) ? args : Array.isArray(args) ? { name: args[0], args: args[1] } : {}
  return gmCommand(a)
}

function commandOfStep(s: Rec): string[] {
  switch (low(s.action)) {
    case 'console':
      return strings(s.command)
    case 'editor.command':
      return strings(s.console)
    case 'gm.run':
      // Lua GM、自定义 GM、宏的名字不是命令，按「跑 GM」算（runsCode）
      return isRec(s.gm) && ['cpp', 'console'].includes(low(s.gm.kind)) ? [gmOf(s.gm)] : []
    case 'api':
      if (low(s.api) === 'gm.run') return [gmOf(s.args)]
      return ['console.run', 'cheat.run'].includes(low(s.api)) ? [strings(s.args).join('\n')] : []
    default: {
      const cmd = commandOf(s.function, s.args)
      return cmd === undefined ? [] : [cmd]
    }
  }
}

/** 这些步骤会在控制台里跑的命令 */
export const stepCommands = (v: unknown): string[] =>
  stepsIn(v)
    .flatMap(commandOfStep)
    .map((x) => x.trim())
    .filter(Boolean)

/** 有没有执行 Lua 代码、跑 GM 的步骤（控制台命令在 stepCommands） */
export const runsCode = (v: unknown): boolean =>
  stepsIn(v).some(
    (s) =>
      ['lua', 'luafn', 'gm.run'].includes(low(s.action)) ||
      (low(s.action) === 'api' && ['gm.run', 'gm.lua'].includes(low(s.api))),
  )

/** 调编辑器函数库、Python 库的静态函数：和 ue_call 写 class 一样，编辑器里的什么都能改 */
export const callsEditorLibrary = (v: unknown): boolean =>
  stepsIn(v).some((s) => !s.obj && /^U?(Editor|AssetTools|Python)\w*\./i.test(String(s.function ?? '')))
