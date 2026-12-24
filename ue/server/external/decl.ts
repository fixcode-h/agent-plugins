import type { ExternalDecl, McpTool } from '../../../sdk/server.ts'
import { describe } from '../op-describe.ts'
import { gmCommand } from '../safety/commands.ts'
import { stepCommands } from '../safety/gt-steps.ts'
import { selfTestWhat } from '../self-test-gate.ts'
import { t } from '../util.ts'
import { uePerm } from './perms.ts'
import { outsideText } from './text.ts'

/**
 * 哪些 ue_* 对面板外的 Agent 开放、归「外面能做什么」的哪一行、弹窗里怎么说（面板 ADR 0114）。
 * 工具定义不动，列工具和能力目录时套上去（withExternal）。没写在这里的不对外：
 * VS 调试的几个外面用 UEToVS 自己的，不经面板
 */
type Args = Record<string, unknown>

const str = (v: unknown) => (typeof v === 'string' ? v : v === undefined || v === null ? '' : JSON.stringify(v))

/** 弹窗里「要做什么」：命令、代码的开头要看得见，后面 runOp 里再确认同一条命令时就不会弹第二遍 */
const ASKS: Readonly<Record<string, (a: Args) => string>> = {
  ue_console: (a) => (a.command ? t('执行控制台命令：{cmd}', { cmd: str(a.command) }) : ''),
  ue_gm: (a) => {
    if (a.action === 'macro') return t('执行 GM 宏：{name}', { name: str(a.name) })
    if (a.action === 'run')
      return t('执行 GM：{name}', {
        name: Array.isArray(a.args) ? gmCommand(a) : `${str(a.name)} ${str(a.args)}`.trim(),
      })
    if (a.action === 'save')
      return t('保存 GM 到团队共用的 GM 库：{name}', { name: str((a.def as { name?: unknown } | undefined)?.name) })
    if (a.action === 'remove') return t('从团队共用的 GM 库里删掉：{name}', { name: str(a.name) })
    return ''
  },
  ue_lua: (a) => {
    if (a.action === 'call')
      return t('调 Lua 函数：{fn}', { fn: `${str(a.lua)}(${Array.isArray(a.args) ? a.args.map(str).join(', ') : ''})` })
    return (!a.action || a.action === 'exec') && a.code
      ? t('执行 Lua：{code}', { code: `\n${str(a.code).trim()}` })
      : ''
  },
  ue_call: (a) => {
    if (!a.function) return ''
    const what = describe(a.class ? 'editor.call' : 'call', a)
    return a.select ? `${what}\nselect ${str(a.select)}` : what
  },
  ue_python: (a) => t('执行 Python：{code}', { code: `\n${str(a.code).trim()}` }),
  ue_asset: (a) => {
    if (a.action !== 'delete') return ''
    // 按条件选的看不出有哪几个：把条件写出来
    return describe('asset.delete', a.select && !a.path ? { ...a, path: `select ${str(a.select)}` } : a)
  },
  ue_log: (a) => (a.action === 'clear' ? t('清空 UE 日志（不能撤回）') : ''),
  // 临时步骤里带着命令的，命令也要看得见
  ue_gametest: (a) =>
    [selfTestWhat('ue_gametest', a), ...stepCommands(a.action === 'step' ? a.step : a.steps)]
      .filter(Boolean)
      .join('\n'),
  ue_perf: (a) => {
    if (a.action !== 'record') return ''
    const steps = (Array.isArray(a.steps) ? a.steps : []) as Args[]
    const runs = steps.map((s) => (s.console ? str(s.console) : s.gm ? gmCommand({ name: s.gm, args: s.args }) : ''))
    return [t('录一段性能 trace'), ...runs].filter(Boolean).join('\n')
  },
  ue_capture: (a) => (a.action === 'delete' ? t('删除性能抓取文件（不能撤回）：{id}', { id: str(a.id) }) : ''),
  ue_forge: (a) => {
    const configs = a.configs ?? (a.config ? [a.config] : [])
    if (a.action === 'import') return describe('forge.import', { ...a, configs })
    return a.action === 'export' ? describe('forge.export', { assets: a.assets ?? (a.asset ? [a.asset] : []) }) : ''
  },
}

const TOOLS = [
  'ue_status',
  'ue_log',
  'ue_screenshot',
  'ue_find',
  'ue_get',
  'ue_set',
  'ue_lua',
  'ue_call',
  'ue_console',
  'ue_gm',
  'ue_asset',
  'ue_blueprint',
  'ue_compile',
  'ue_save',
  'ue_undo',
  'ue_editor',
  'ue_python',
  'ue_gametest',
  'ue_perf',
  'ue_capture',
  'ue_forge',
] as const

/**
 * 一次只跑一个的：编译互相等锁，换地图、开关 PIE、跑测试、导入配置撞在一起谁都做不成。
 * 只看状态的、等进度的、停下来的归「查」，不排队（按权限行认）：停测试不能等测试跑完
 */
const EXCLUSIVE: Readonly<Record<string, string>> = {
  ue_compile: 'ue-compile',
  ue_editor: 'ue-editor',
  ue_gametest: 'ue-gametest',
  ue_forge: 'ue-forge',
}

/** 整个工具从来不改东西的才写：只读的 Claude Code 会同时跑几个，标错会撞车 */
const READ_ONLY = new Set<string>(['ue_status', 'ue_screenshot', 'ue_find', 'ue_get'])

/** 说明和用法跟着工具原文走，在 withExternal 里补 */
export const EXTERNAL: Readonly<Record<string, ExternalDecl>> = Object.fromEntries(
  TOOLS.map((name): [string, ExternalDecl] => [
    name,
    {
      needs: ['project'],
      // 写成字符串的，那一行设成「不许」（默认就是）时整个不列；别的按每次的参数算
      perm: name === 'ue_python' ? 'python' : (args) => uePerm(name, args),
      ...(ASKS[name] && { ask: ASKS[name] }),
      ...(EXCLUSIVE[name] && { exclusive: EXCLUSIVE[name] }),
    },
  ]),
)

type Described = Pick<McpTool, 'name' | 'description' | 'guide' | 'external' | 'readOnly'>

/** 列工具（index.ts 的 tools）和能力目录（catalog）都要套：没接入项目时列哪些看的是目录 */
export const withExternal = <T extends Described>(tools: T[]): T[] =>
  tools.map((x) => {
    const decl = Object.hasOwn(EXTERNAL, x.name) ? EXTERNAL[x.name] : undefined
    if (!decl) return x
    return { ...x, external: { ...decl, ...outsideText(x) }, ...(READ_ONLY.has(x.name) && { readOnly: true }) }
  })
