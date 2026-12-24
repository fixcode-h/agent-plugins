/**
 * select 写错键名时，以前是悄悄忽略、退回整个 /Game：配上删除、改属性就是对全项目动手（体检 P04）。
 * 不认识的键直接报错；写操作还得至少有一个真正缩小范围的条件；删除要带数量核对。纯函数，单测直接跑
 */
const ASSET_KEYS = ['kind', 'path', 'paths', 'class', 'parent', 'name', 'exclude', 'prefix', 'tags', 'recursive']
const ACTOR_KEYS = ['kind', 'class', 'tag', 'prefix', 'world']
/** 真正缩小范围的条件：只给 class、exclude、recursive 时选中的还是整个 /Game 里的一大片 */
const NARROW = ['path', 'paths', 'parent', 'name', 'prefix', 'tags']

const given = (v: unknown) =>
  !(
    v === undefined ||
    v === null ||
    v === '' ||
    (Array.isArray(v) && !v.length) ||
    (typeof v === 'object' && !Object.keys(v as object).length)
  )

export function selectProblem(s: Record<string, unknown>, write: boolean): string | undefined {
  const kind = s.kind ?? 'asset'
  if (kind !== 'asset' && kind !== 'actor')
    return `select.kind 只能是 asset（默认）或 actor，给的是 ${JSON.stringify(kind)}`
  const keys = kind === 'actor' ? ACTOR_KEYS : ASSET_KEYS
  const bad = Object.keys(s).filter((k) => !keys.includes(k))
  if (bad.length)
    return `没有执行：select 不认识 ${bad.join('、')}，${kind === 'actor' ? '选关卡 Actor' : '选资源'}能写的是 ${keys.join('、')}`
  if (!write) return undefined
  if (kind === 'actor')
    return ['class', 'tag', 'prefix'].some((k) => given(s[k]))
      ? undefined
      : '没有执行：改一批关卡 Actor 时 select 至少要写 class、tag、prefix 里的一个，不然选中的是整个关卡'
  if (!NARROW.some((k) => given(s[k])))
    return `没有执行：改资源时 select 至少要写 ${NARROW.join('、')} 里的一个，不然选中的是整个 /Game。确实要改整个项目就写明 path:"/Game"`
  return undefined
}

/** 批量删除：先看清单，再带上看到的数量，数量对不上不删 */
export function deleteProblem(paths: string[], a: Record<string, unknown>): string | undefined {
  if (a.dryRun) return undefined
  if (Number(a.expect) === paths.length) return undefined
  const head = paths.slice(0, 10).join('、') + (paths.length > 10 ? ` 等` : '')
  return `没有执行：select 选中 ${paths.length} 个要删的资源（${head}）${
    a.expect === undefined ? '' : `，和 expect=${a.expect} 对不上`
  }。先带 dryRun=true 看清单和引用情况，确认就是这些，再带 expect=${paths.length} 真删`
}
