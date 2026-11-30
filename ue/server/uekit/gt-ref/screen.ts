/**
 * ue_gametest look what=screen（GameTest 2.11.0「按规则选控件」）：Agent 写测试时看此刻屏上有什么、拿到能写进脚本的规则。
 * 面板「选对象」是在界面上挑，这里是同一套规则的文字版：不带 node 列控件树（gt.tree，含列表条目），
 * 带 node 时出这个控件的引用（gt.refFor：类 + 在哪找 + 唯一标识组，和面板抓取、录制出的一样）。
 * 以前 Agent 只能读 WBP 资产的静态树（look widgets），看不到运行时生成的条目，就以为条目选不了（2026-11-30 用户反馈）。
 */
type A = Record<string, unknown>
type Op = (name: string, args?: A, timeout?: number) => Promise<A>

interface TreeNode {
  id: string
  parent?: string
  depth: number
  class: string
  name?: string
  user?: boolean
  part?: string
  ownerClass?: string
  onScreen?: boolean
  text?: string
  container?: { kind: string; entryClass?: string; count?: number }
  entry?: { container: string; index: number }
}

const num = (v: unknown, d: number) => (Number.isFinite(Number(v)) && v !== '' && v !== undefined ? Number(v) : d)

/** 一个节点压成一行：缩进表示层级，id 给 node= 用；纯布局的面板（没字、不是界面也不是容器）不占行 */
export function screenLine(n: TreeNode): string | undefined {
  const bits: string[] = []
  if (n.entry) bits.push(`条目#${n.entry.index}`)
  bits.push(n.class.replace(/_C$/, ''))
  if (n.part) bits.push(`part=${n.part}`)
  if (n.text) bits.push(JSON.stringify(n.text))
  if (n.container) {
    const c = n.container
    bits.push(
      `[${c.kind}${c.count !== undefined ? ` ${c.count} 项` : ''}${c.entryClass ? ` ${c.entryClass.replace(/_C$/, '')}` : ''}]`,
    )
  }
  const layout = !n.user && !n.entry && !n.text && !n.container
  if (
    layout &&
    /^(CanvasPanel|Overlay|SizeBox|ScaleBox|Border|Spacer|NamedSlot|SafeZone|InvalidationBox|RetainerBox)$/.test(
      n.class,
    )
  )
    return undefined
  return `${'  '.repeat(Math.min(n.depth, 12))}${bits.join(' ')} (${n.id})`
}

export async function gtScreen(op: Op, a: A): Promise<A> {
  if (typeof a.node === 'string' && a.node) {
    const r = await op('gt.refFor', { node: a.node })
    return {
      ...r,
      hint: '把 target（点到的是部件时）或 ref 写进脚本；ask=true 表示没挑出够用的标识，用 look what=props 看属性自己补 ident。规则写法见 look what=docs query=按规则选控件',
    }
  }
  // 只列看得见的：藏起来的（对象池、折叠的）点不到，列出来只会让 Agent 挑错
  const args: A = { onlyVisible: true, limit: 1500 }
  if (typeof a.filter === 'string' && a.filter) args.filter = a.filter
  const res = await op('gt.tree', args)
  const nodes = Array.isArray(res.nodes) ? (res.nodes as TreeNode[]) : []
  const lines = nodes.map(screenLine).filter((x): x is string => !!x)
  const offset = Math.max(0, num(a.offset, 0))
  const limit = Math.min(Math.max(1, num(a.limit, 150)), 400)
  const page = lines.slice(offset, offset + limit)
  const more = offset + page.length < lines.length
  return {
    count: page.length,
    total: lines.length,
    ...(more ? { hasMore: true, nextOffset: offset + page.length } : {}),
    ...(res.truncated ? { truncated: true } : {}),
    lines: page,
    hint:
      '括号里是 node：look what=screen node=… 出这个控件能写进脚本的引用（只在这次查看里有效，别写进脚本）。' +
      '条目和运行时生成的控件按规则写：{class: 条目类, in: {obj: 所在界面}, ident: [{prop: "@/TxtName:text", op: "eq", value: …}]}',
  }
}
