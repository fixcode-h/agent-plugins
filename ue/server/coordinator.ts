import type { PluginConfig, PluginRun } from '../../sdk/server.ts'
import { PARENT_HINT } from './uekit/gt-parent.ts'

/**
 * 协调器（只分派子对话、自己不动手的父对话）直接带哪些 UE 工具（面板 ADR 0085 决策 9）。
 * 24 个工具的说明约 1.7 万 token，每次请求都要带，协调器却几乎用不上：只留交代任务和收尾时真会用到的两个，
 * 其余标 deferFor，由面板收进 more_tools——名字和作用还看得到，要用时照样能调。
 * 全能对话自己动手，子对话、派出的子任务、工作流节点是干活的，都不收。
 */

/** 面板的父对话模式名（PluginRun.parentMode），协调器是这个 */
const COORDINATE = 'coordinate'

/** 协调器直接带的：编辑器开没开、有哪些 GameTest 脚本。其余的（包括以后新加的）都收起来 */
export const COORDINATOR_TOOLS = ['ue_status', 'ue_gametest']

/** 用户在插件参数里选了「全部直接带」就不收 */
export const collapses = (config: PluginConfig) => config.coordinatorTools !== 'all'

/** 给工具定义标上哪些在协调器里收起来。旧面板不认 deferFor，效果是全部直接列出 */
export const withDeferral = <T extends { name: string }>(tools: T[], config: PluginConfig) =>
  collapses(config)
    ? tools.map((x) => (COORDINATOR_TOOLS.includes(x.name) ? x : { ...x, deferFor: [COORDINATE] }))
    : tools

/**
 * 这一轮有没有收起来：看面板给的模式。旧面板没有这个字段，工具是全带的，用法说明也要用全带的那份；
 * 不拿 isParentRun 判断——它管的是测试交不交出去，旧面板上全能对话也算在里面
 */
export const collapsedIn = (run: Pick<PluginRun, 'parentMode'>, config: PluginConfig) =>
  run.parentMode === COORDINATE && collapses(config)

/** 收起来时给协调器的用法说明：全带的那份逐个讲怎么直接调，照着做会调不到 */
export const COORDINATOR_HINT = `## UE 工具
这个对话所在的项目接入了 UE（面板「UE」页）。改属性、改资源和蓝图（含蓝图编译和保存）、看日志、抓性能、断点调试这些活交给子对话做：它们直接带着全部 ue_* 工具。你直接带着的是：
- ue_status：看引擎、有哪些进程和世界、编辑器开没开、哪些操作被权限关掉了，交代任务前先看一眼。
- ue_gametest（项目装了 GameTest 才有）：look 查有哪些测试脚本、哪份覆盖了改过的文件，validate 检查脚本。
${PARENT_HINT}
- 其余 ue_* 收在 more_tools 里（有哪些、做什么看它的说明）：用户就要你看一眼或改一下、不值得开子对话时，先调 more_tools 只写 name（例如 ue/ue_log）看参数，再带上 arguments 调。
- 验证到编译为止；GameTest 只在用户要求在游戏里验证时才安排子对话跑，没要求不跑也不问。用户要验证时先 ue_gametest look what=covers changed=[改过的文件] 找覆盖它的脚本；没有就问用户要不要写一份，同意了交给子对话写（ue-gametest-authoring）和跑（ue-gametest-verify）。
- 工具报错原样告诉用户，不要绕过权限或换别的办法偷偷重试。`
