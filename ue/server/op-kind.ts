import { runsPython } from './safety/commands.ts'
import { targetKind } from './safety/targets.ts'

/** 一次操作属于哪一档、要不要走资源：权限、选进程、占用、记录都按它分。纯函数，单测直接跑 */

/**
 * read 只读；runtime 改正在运行的 UE；asset 改资源内容（含蓝图图表）；save 写回磁盘；
 * struct 结构性操作（新建、复制、改名 / 移动）；delete 删除资源（跟结构性操作同一档）；python 执行 Python（按 Python 权限）
 */
export type Kind = 'read' | 'runtime' | 'asset' | 'save' | 'struct' | 'delete' | 'python'

const ASSET_OPS = new Set([
  'assets',
  'asset.classes',
  'datatable',
  'datatable.row',
  'datatable.set',
  'datatable.rows',
  'asset.dirty',
  'asset.save',
  'asset.revert',
  'asset.describe',
  'asset.export',
  'asset.textify',
  'asset.snapshot',
  'asset.refs',
  'asset.validate',
  'asset.create',
  'asset.duplicate',
  'asset.rename',
  'asset.delete',
  'asset.undo',
  // UELink 2.16：导入外部文件、重新导入、编辑器函数库
  'asset.import',
  'asset.reimport',
  'editor.functions',
  'editor.call',
  'bp.outline',
  'bp.graph',
  'bp.find',
  'bp.node_search',
  'bp.edit',
  'bp.compile',
  'python',
  // 编辑器小工具：重定向器、Tag 的引用方都只有资源注册表知道，编辑器没开时后台编辑器也能做
  'asset.redirectors',
  'tags.refs',
  // AssetForge（UEKit 扩展）：读配置和资产，编辑器没开时后台编辑器也能做
  'forge.health',
  'forge.kinds',
  'forge.entries',
  'forge.describe',
  'forge.plan',
  'forge.diff',
  'forge.import',
  'forge.export',
  'forge.job',
  'forge.stop',
])
const PATH_OPS = new Set(['props', 'get', 'functions', 'set', 'call', 'umg.tree', 'object.refs', 'components'])

export function kindOf(op: string, args: Record<string, unknown>): Kind {
  switch (op) {
    // 控制台里的 py 命令和 ue_python 一样什么都能做：按执行 Python 的权限走，不然只读设置拦不住（体检 RT-07）
    case 'console':
      return runsPython(String(args.command ?? '')) ? 'python' : 'runtime'
    case 'cvar.set':
    case 'gm.run':
    case 'call':
    case 'log.clear':
    case 'livecoding':
    case 'lua.set':
    case 'lua.exec':
    case 'lua.gm':
    // 2.4：调 Lua 函数、重载模块都在改正在运行的游戏，按运行时权限走（不像 lua.exec 每次确认，设计稿四.1）
    case 'lua.call':
    case 'lua.reload':
      return 'runtime'
    case 'pie':
      return args.action === 'start' || args.action === 'stop' ? 'runtime' : 'read'
    // 打开地图（UELink 2.22）：换的是编辑器里的关卡，不改资源；没保存的改动由 editor-tools/map.ts 先处理
    case 'editor.map':
      return args.action === 'open' ? 'runtime' : 'read'
    // GameTest（UEKit 扩展）：跑场景、单步、录制都在驱动正在运行的游戏
    case 'gt.run':
    case 'gt.step':
    case 'gt.record.start':
    case 'gt.record.mark':
    case 'gt.record.move':
    case 'gt.record.stop':
    // 录 UE 编辑器操作（GameTest 1.11.0）：只是开始盯编辑器事件，不改资产
    case 'gt.editrec.start':
    case 'gt.editrec.mark':
    case 'gt.editrec.stop':
      return 'runtime'
    // AssetForge：导入把配置写成资产并保存（演练只读），导出把资产写回配置文件
    case 'forge.import':
      return args.dryRun ? 'read' : 'save'
    case 'forge.export':
      return 'asset'
    // 批量的路径在 paths / items 里：以前只看 path，批量改资源一直被当成改运行时对象，占用、只读设置、P4 提醒全跳过（体检 M03）
    case 'set':
      if (args.dryRun) return 'read'
      return targetKind(args) === 'asset' ? 'asset' : 'runtime'
    case 'datatable.set':
    case 'datatable.rows':
      return args.dryRun ? 'read' : 'asset'
    case 'asset.revert':
    case 'asset.undo':
    case 'bp.edit':
    case 'bp.compile':
      return 'asset'
    case 'asset.create':
    case 'asset.duplicate':
    case 'asset.rename':
      // 演练只检查能不能做，不留改动
      return args.dryRun ? 'read' : 'struct'
    case 'asset.delete':
      return args.dryRun ? 'read' : 'delete'
    // 导入外部文件、重新导入：会新建或整个换掉资源，不进撤销栈，按结构性操作确认
    case 'asset.import':
    case 'asset.reimport':
      return args.dryRun ? 'read' : 'struct'
    // 编辑器函数库的静态函数什么都能做（删资源、改设置……），和执行 Python 同一档权限
    case 'editor.call':
      return 'python'
    // 修复重定向器会改写、保存引用方并删掉重定向器；在关卡里放 / 删 Actor 改的是关卡：都按结构性操作确认
    case 'asset.redirectors':
      return args.fix ? 'struct' : 'read'
    case 'editor.spawn':
    case 'editor.destroy':
      return 'struct'
    case 'python':
      return 'python'
    case 'asset.save':
      return 'save'
    default:
      return 'read'
  }
}

/** 这一步要不要走资源（编辑器没开时转给后台编辑器） */
export function wantsAssets(op: string, args: Record<string, unknown>) {
  if (ASSET_OPS.has(op)) return true
  return PATH_OPS.has(op) && targetKind(args) === 'asset'
}

/**
 * 演练要哪一版 UELink 起才认：旧版不认识 dryRun，会当成真改（体检 B-06）。返回要求的版本，不用拦时回 undefined
 */
export function dryRunNeeds(op: string, args: Record<string, unknown>): string | undefined {
  if (!args.dryRun) return undefined
  if (op === 'set' || op === 'datatable.rows') return '2.29.0'
  if (op !== 'datatable.set') return undefined
  // 一次改多行的 2.14 起就能演练；单行和批量里的单行 2.29 起
  const rows = (a: Record<string, unknown>) => Array.isArray(a.row) || !!a.where || /[*?]/.test(String(a.row ?? ''))
  const items = Array.isArray(args.items) ? (args.items as Record<string, unknown>[]) : [{}]
  return items.every((i) => rows({ ...args, ...i })) ? undefined : '2.29.0'
}

/**
 * 编辑器里打开的关卡中的对象（不是 PIE、不是单独跑的游戏）：路径和游戏里的一样，只有选定进程后才分得清。
 * 改它是改关卡文件，要按改资源处理——以前当成运行时改动，不进撤销、不提示保存，关掉编辑器就没了（体检 A12）
 */
export const isLevelPath = (p: string) => p.startsWith('/') && /:PersistentLevel/i.test(p) && !/UEDPIE_/i.test(p)
