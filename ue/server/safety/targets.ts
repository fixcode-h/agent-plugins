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
