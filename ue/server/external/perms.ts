import { kindOf } from '../op-kind.ts'
import { kindOf as gmKind } from '../gm-custom/adhoc.ts'
import { parseLuaPath } from '../luapath.ts'
import { isBatch } from '../batch/select-filter.ts'
import { commandOf, commandsIn, functionDoes, gmCommand, runsPython } from '../safety/danger.ts'

/**
 * 面板外的 Agent 调 ue_* 时归「外面能做什么」的哪一行（清单 mount.perms 的 id，面板 ADR 0114）。两道：
 * - uePerm：开头按这次的参数算，用户在弹窗里同意的是它；
 * - opPerm：真发给 UE 之前按操作再算一次（ops.ts 的 runOp）。宏里的一步、脚本展开出来的，参数上看不见。
 * 没登记的工具和 action 一律按 exec：以后加了动作忘了写，结果是多问一次，不是悄悄放行
 */
export type UePerm = 'read' | 'write' | 'play' | 'call' | 'exec' | 'gametest' | 'destroy' | 'python'

type Args = Record<string, unknown>
type Perm = UePerm | readonly UePerm[]
type Rule = Perm | ((a: Args) => Perm)

interface ToolRules {
  /** 不看 action 就定得下来的，先看它 */
  first?: (a: Args) => UePerm | undefined
  /** 没写 action 时算哪个：必须和工具处理函数里的默认一样 */
  fallback?: (a: Args) => string
  actions: Record<string, Rule>
}

/**
 * 演练只检查、不动手，降成只读。只写在真的认 dryRun 的动作上：别的动作带着它照样真做，
 * 一律降档就等于给所有动作开了后门。必须是 true 这个值，工具各处判断真假的写法不完全一样
 */
const dry =
  (perm: UePerm): Rule =>
  (a) =>
    a.dryRun === true ? 'read' : perm

/** 控制台命令看内容：py 能做的事和 ue_python 一样多 */
const command = (cmd: string): UePerm => (runsPython(cmd) ? 'python' : 'exec')

/**
 * Lua 自带的、能跑系统命令或任意代码的：调它们就不是「调一个函数」了，和执行 Lua 代码同一行。
 * 只列自带的库名和全局函数名：项目自己的函数叫什么都有（SaveSystem.load 不算）
 */
const RAW_LUA_LIBS = new Set(['os', 'io', 'debug', 'package'])
const RAW_LUA_FNS = new Set(['load', 'loadstring', 'loadfile', 'dofile', 'require'])

function rawLua(keys: readonly unknown[], from?: unknown): boolean {
  // 从某个对象的实例表开始的：里面叫 load 的是项目自己的方法
  if (from) return false
  let path = keys.map(String).filter((k) => k !== '_G')
  // package.loaded["Game.Bag"].Add 是调项目模块的正常写法，看的是模块名
  if (path[0] === 'package' && path[1] === 'loaded') path = path.slice(2)
  return RAW_LUA_LIBS.has(path[0]) || (path.length === 1 && RAW_LUA_FNS.has(path[0]))
}

/** GM、GameTest 的对象写成 Lua 自带库的：来源字符串 @luaMod.os，或匹配规则 {class: 'lua:os'} */
function rawLuaObject(o: unknown): boolean {
  const said =
    typeof o === 'string'
      ? /^@luaMod\.([^.]+)/.exec(o)?.[1]
      : /^lua:(.+)/.exec(String((o as { class?: unknown } | undefined)?.class ?? ''))?.[1]
  return !!said && (RAW_LUA_LIBS.has(said) || said === '_G')
}

const isObj = (v: unknown): v is Args => !!v && typeof v === 'object' && !Array.isArray(v)

/** 调一个函数：等于执行 Python、删资源的按那两行，带控制台命令的看命令，别的是 call */
const calling = (fn: unknown, args: unknown): UePerm => {
  const does = functionDoes(fn)
  if (does) return does
  const cmd = commandOf(fn, args)
  return cmd === undefined ? 'call' : command(cmd)
}

/**
 * C++ 类的默认对象（/Script/某模块.Default__某个库）：对着它调函数，就是换个写法调函数库的静态函数，
 * 不能因为写的是 path 不是 class 就按「调对象函数」放过去
 */
const isClassDefault = (path: unknown) => /\/Script\/.*Default__/i.test(String(path ?? ''))

function luaCall(a: Args): UePerm {
  const keys = parseLuaPath(String(a.lua ?? ''))
  return rawLua(keys, a.path) ? 'exec' : calling(keys.at(-1), a.args)
}

function gmCall(a: Args): UePerm {
  if (!isObj(a.def)) return 'call'
  const kind = gmKind(a.def)
  if (kind === 'get') return 'call'
  if (kind === 'set') return 'write'
  return rawLuaObject(a.def.obj) ? 'exec' : calling(a.def.function, a.def.args)
}

/** 编辑器函数库的静态函数什么都能做，和执行 Python 同一行；对象上的函数是 call */
const ueCall = (a: Args): UePerm =>
  a.class || (!a.path && a.query) || isClassDefault(a.path) ? 'python' : calling(a.function, a.args)

const all = (perm: Rule, ...actions: string[]) => Object.fromEntries(actions.map((x) => [x, perm]))

const TOOLS: Record<string, Rule | ToolRules> = {
  ue_status: 'read',
  ue_screenshot: 'read',
  ue_find: 'read',
  ue_get: 'read',
  ue_set: dry('write'),
  ue_save: 'write',
  // 带 job 是接着等上一次的，不再动手；ue_save 不一样，编译过了接着存盘
  ue_compile: (a) => (a.job ? 'read' : 'write'),
  ue_undo: (a) => (a.id ? 'write' : 'read'),
  ue_python: 'python',
  ue_log: {
    fallback: () => 'tail',
    actions: { ...all('read', 'tail', 'crashes'), clear: 'destroy' },
  },
  ue_console: {
    fallback: (a) => (a.command ? 'run' : a.name ? 'set' : 'cvars'),
    actions: {
      ...all('call', 'cvars', 'config', 'tags'),
      set: 'write',
      run: (a) => command(String(a.command ?? '')),
    },
  },
  ue_gm: {
    actions: {
      list: 'call',
      call: gmCall,
      run: (a) => (a.source === 'custom' || a.source === 'lua' ? 'exec' : command(gmCommand(a))),
      macro: 'exec',
      save: dry('exec'),
      remove: 'exec',
    },
  },
  ue_lua: {
    fallback: () => 'exec',
    actions: {
      // 按名字执行用户批准过的片段；同时写了 code 时工具执行的是 code
      exec: (a) => (a.snippet !== undefined && !a.code ? 'call' : 'exec'),
      call: luaCall,
      ...all('read', 'check', 'modules', 'errors'),
      ...all('call', 'snap', 'profile', 'leaks'),
      ...all('play', 'reload', 'compile'),
    },
  },
  ue_call: {
    // 批量走的是编辑器函数库，工具里先于 action 判断
    first: (a) => (isBatch(a) ? 'python' : undefined),
    fallback: (a) => (a.function ? 'call' : 'list'),
    actions: { list: 'read', call: ueCall },
  },
  ue_asset: {
    first: (a) => (a.job ? 'read' : undefined),
    actions: {
      ...all('read', 'describe', 'export', 'refs', 'validate', 'rows', 'row', 'dirty', 'help'),
      ...all(dry('write'), 'create', 'duplicate', 'rename', 'import', 'reimport', 'set', 'add', 'remove'),
      delete: dry('destroy'),
      revert: 'write',
      open: 'play',
    },
  },
  ue_blueprint: {
    first: (a) => (a.job ? 'read' : undefined),
    actions: { ...all('read', 'outline', 'graph', 'node_search', 'help'), edit: dry('write') },
  },
  ue_editor: {
    actions: {
      ...all('read', 'wait_ready', 'pie_status'),
      ...all('write', 'spawn', 'destroy'),
      ...all('play', 'start_editor', 'pie_start', 'pie_stop', 'livecoding', 'background_start', 'background_stop'),
      // 换地图前先存盘的，和 ue_save 一样会签出、写文件
      open_map: (a) => (a.unsaved === 'save' ? ['play', 'write'] : 'play'),
    },
  },
}

const hasActions = (r: Rule | ToolRules): r is ToolRules => typeof r === 'object' && 'actions' in r

/** 单测核对「每个 action 都写了归哪一行」用；没有 action 的工具回空数组，没登记的工具回 undefined */
export function listedActions(tool: string): string[] | undefined {
  if (!Object.hasOwn(TOOLS, tool)) return undefined
  const r = TOOLS[tool]
  return hasActions(r) ? Object.keys(r.actions) : []
}

export function uePerm(tool: string, args: Args): Perm {
  if (!Object.hasOwn(TOOLS, tool)) return 'exec'
  const r = TOOLS[tool]
  const say = (x: Rule) => (typeof x === 'function' ? x(args) : x)
  if (!hasActions(r)) return say(r)
  const first = r.first?.(args)
  if (first) return first
  const action = String(args.action ?? '') || r.fallback?.(args) || ''
  return Object.hasOwn(r.actions, action) ? say(r.actions[action]) : 'exec'
}

/** 自定义 GM、宏展开出来的函数调用，等于执行 Python、删资源的 */
function calledIn(op: string, args: Args): UePerm | undefined {
  if (op === 'call') return isClassDefault(args.path) ? 'python' : functionDoes(args.function)
  if (op === 'lua.call') return functionDoes(Array.isArray(args.keys) ? args.keys.at(-1) : '')
  if (op === 'gt.step') return functionDoes((isObj(args.step) ? args.step : args).function)
  return undefined
}

/**
 * 这次操作单看自己该归哪一行；不用另外问的回 undefined。只认收不回、或者等于执行任意东西的几种：
 * 别的开头已经按参数问过。lua.exec 不在这里，safety/perms.ts 的 lua-exec 那张确认管着，批准过的片段照旧不问
 */
export function opPerm(op: string, args: Args): UePerm | undefined {
  const kind = kindOf(op, args)
  if (kind === 'python') return 'python'
  if (kind === 'delete') return 'destroy'
  const does = calledIn(op, args)
  if (does) return does
  const commands = commandsIn(op, args)
  if (commands.length) return commands.some(runsPython) ? 'python' : 'exec'
  if (op === 'lua.gm') return 'exec'
  if (op === 'lua.call') return rawLua(Array.isArray(args.keys) ? args.keys : [], args.path) ? 'exec' : undefined
  if (op === 'gt.step' && isObj(args.objects))
    return Object.values(args.objects).some(rawLuaObject) ? 'exec' : undefined
  return undefined
}
