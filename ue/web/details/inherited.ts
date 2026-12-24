/** 蓝图里继承来的组件（UELink 2.29 起才说得清模板存在谁那里，旧桥接不给，照直接改 path 走） */
export interface InheritedComp {
  /** 正在看的蓝图 */
  bp: string
  name: string
  /** 现在这份模板存在哪个蓝图里 */
  owner: string
  /** 当前蓝图已经有自己的一份：path 就是它，照常 set */
  own: boolean
  /** 第一次改完当前蓝图多了自己的一份：重读组件，把 path 换成它 */
  reread: () => Promise<unknown>
}

/**
 * 改一个值发哪个操作。继承来的、还没有自己的一份时 path 是父蓝图的模板，写它会连别的子蓝图一起改：
 * 改用 set_component，只在当前蓝图里留一份
 */
export function writeCall(path: string, comp: InheritedComp | undefined, prop: string, args: Record<string, unknown>) {
  if (!comp || comp.own) return { op: 'set', args: { path, prop, ...args } }
  // 改完会编译这个蓝图，大的要一两分钟
  const ops = [{ op: 'set_component', name: comp.name, prop, ...args }]
  return { op: 'bp.edit', args: { path: comp.bp, ops }, timeout: 300000 }
}
