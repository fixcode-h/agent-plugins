import { op } from './api.ts'
import type { Comp } from './CompTree.tsx'

/** bp.outline 的 components：这个蓝图自己加的组件 */
export interface ScsNode {
  name: string
  class: string
  template?: string
  children?: ScsNode[]
  /** 从根走不到的，运行时不会创建（UELink 2.29 起） */
  orphan?: boolean
}

/**
 * 继承来的组件、当前蓝图还没有自己的一份：path 是父蓝图的模板，拿它去 set 会连别的子蓝图一起改。
 * 旧桥接不给 owner，分不清是谁的，照以前的走
 */
export const needsOverride = (c: Comp) => !!c.inherited && !!c.owner && !c.overridden

/** 不会创建的组件 `components` 不给、只有大纲里有：补到组件树最后，不然页面上看不到它，会以为没有而再加一遍 */
export function withOrphans(items: Comp[], nodes: ScsNode[] = []): Comp[] {
  const have = new Set(items.map((c) => c.name))
  const out: Comp[] = []
  const add = (n: ScsNode, parent: string) => {
    if (have.has(n.name)) return
    const path = n.template || n.name
    const scene = !!n.children?.length || !NOT_SCENE.test(n.class)
    out.push({ path, name: n.name, class: n.class, parent, root: false, scene, created: 'blueprint', orphan: true })
    for (const k of n.children ?? []) add(k, path)
  }
  for (const n of nodes) if (n.orphan) add(n, '')
  return out.length ? [...items, ...out] : items
}

/** 旧桥接猜不出 SCS 组件是不是场景组件（bp.outline 不给），按类名认常见的非场景组件，其余当场景组件 */
export const NOT_SCENE = /Movement|InputComponent|Perception|PawnNoise|^ActorComponent$/i

/** 取数的函数：资源页直接调桥接；GameTest 选对象弹窗传它自己的 rpc（演示和「刷新」按它换） */
export type CompRpc = <T>(project: string, name: string, args: Record<string, unknown>) => Promise<T>
const slowOp: CompRpc = (project, name, args) => op(project, name, args, undefined, 120000)

/**
 * 蓝图资源的组件树：UELink 2.2.0 起 `components` 直接给全（C++ 组件 + 蓝图组件列表，带挂接关系，回包有 scs）。
 * 旧桥接只给类默认对象上的 C++ 组件，这里用 bp.outline 的组件列表补上自己这一层蓝图加的，
 * 没写父组件的照 UE 的规矩挂到根组件上（父蓝图加的组件和显式指定的父组件旧桥接拿不到，升级桥接后才准）。
 * 不是 Actor 蓝图（控件蓝图、函数库）时返回 null，资源页就不显示组件栏
 */
export async function loadBlueprintComps(
  project: string,
  path: string,
  call: CompRpc = slowOp,
): Promise<Comp[] | null> {
  type R = { items: Comp[]; scs?: boolean }
  const read = () => call<R>(project, 'components', { path })
  let r: R
  try {
    r = await read()
  } catch {
    // 桥接的 components 只找内存里已有的对象、不加载（为 Actor 页设计的）：刚搜到、还没打开过的蓝图资源在这里会报「找不到对象」，
    // 和右边属性同时发出去时也会抢在属性加载它之前。先用属性读取（会加载，筛一个不存在的名字，几乎不回内容）把资源加载进来再读一次；
    // 再失败才算不是 Actor 蓝图（控件蓝图、函数库）
    try {
      await call(project, 'props', { path, filter: '__agent_panel_load__', maxChars: 1 })
      r = await read()
    } catch {
      return null
    }
  }
  if (r.scs) return r.items
  const outline = await call<{ components?: ScsNode[] }>(project, 'bp.outline', { path }).catch(() => null)
  const items = [...r.items]
  let root = items.find((c) => c.root)?.path ?? ''
  const add = (n: ScsNode, parent: string) => {
    const scene = !!n.children?.length || !NOT_SCENE.test(n.class)
    const p = n.template || `${path}#${n.name}`
    let par = scene ? parent : ''
    let isRoot = false
    if (scene && !par) {
      if (root) par = root
      else {
        root = p
        isRoot = true
      }
    }
    items.push({ path: p, name: n.name, class: n.class, parent: par, root: isRoot, scene, created: 'blueprint' })
    for (const k of n.children ?? []) add(k, scene ? p : par)
  }
  for (const n of outline?.components ?? []) {
    // 默认场景根在已经有根组件时不会建出来，它下面的直接挂到根上
    if (n.name === 'DefaultSceneRoot' && root) for (const k of n.children ?? []) add(k, root)
    else add(n, '')
  }
  return items
}
