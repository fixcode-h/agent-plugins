import type { Target } from '../types.ts'

/**
 * 一次调用改的是资源还是运行时对象：权限、占用、P4、记录和撤回都按它分。
 * 以前只看 args.path，批量（paths / items）时 path 是空的，被当成运行时对象：
 * 占用检查、只读设置、P4 落后提醒全跳过了（体检 M03 / M-05）。纯函数，单测直接跑
 */

/** 运行时对象的路径：关卡里的 Actor、PIE 世界、临时包；其余以 / 开头的当资源 */
export function isRuntimePath(p: string) {
  return !p.startsWith('/') || /:PersistentLevel|UEDPIE_|^\/Temp\/|^\/Engine\/Transient/i.test(p)
}

/** /Game/A/BP_X.BP_X_C、/Game/A/BP_X.BP_X:Comp → /Game/A/BP_X */
export const packageOf = (assetPath: unknown) => String(assetPath ?? '').split(/[.:]/)[0]

/** /Game/A/BP_X → /Game/A/BP_X.BP_X：旧 UELink 只给包名时会找到包本身，编译报「不是蓝图（是 Package）」 */
export function objectPathOf(assetPath: string) {
  if (!assetPath.startsWith('/') || assetPath.includes('.')) return assetPath
  return `${assetPath}.${assetPath.split('/').pop()}`
}

/** 参数里的每个资源路径（paths 或 items[].path） */
export function itemPaths(args: Record<string, unknown>): string[] {
  if (Array.isArray(args.paths)) return args.paths.map(String)
  if (Array.isArray(args.items)) return args.items.map((x) => String((x as { path?: unknown })?.path ?? ''))
  return []
}

export type TargetKind = 'asset' | 'runtime' | 'mixed'

export function targetKind(args: Record<string, unknown>): TargetKind {
  const many = itemPaths(args)
  const list = many.length ? many : [String(args.path ?? '')]
  const runtime = list.filter(isRuntimePath).length
  return runtime === list.length ? 'runtime' : runtime ? 'mixed' : 'asset'
}

/**
 * 资源操作该发给后台编辑器时回它的名片：前台编辑器没开、后台的开着，又没指定别的进程。
 * 网页把上次在目标下拉里选的 'editor' 一直存着带过来，编辑器早关了也一样，按没指定算；
 * 写明 'game' / 'server' 或 PID 的是要看那个进程里的值，不改。
 * 选进程（ops.ts）和要不要从磁盘读（uasset/route.ts）都用它：各判各的时，一边说「问后台编辑器」，一边又选到游戏进程或报找不到
 */
export function backgroundFor<T extends { kind: string }>(cards: T[], target: Target | undefined): T | undefined {
  if (cards.some((x) => x.kind === 'editor')) return undefined
  const want = target?.instance
  if (want && want !== 'editor' && want !== 'background') return undefined
  return cards.find((x) => x.kind === 'background')
}
