import { walk, type Component, type Widget } from '../umg.ts'
import { DATA_FIELD_PROP, bindMap } from '../design-data.ts'
import { bindTargets } from './binding.ts'

/** 读了某个字段的控件：数据页「用在」点了跳到画板选中它 */
export interface FieldUser {
  /** 所在的树：主界面是空字符串，子控件是名字 */
  tree: string
  id: string
  /** 面板显示用：子控件里的写「子控件 / 控件」 */
  label: string
  /** 绑在哪个属性上 */
  prop: string
}

/** 每个字段被哪些控件读（Bind 和旧写法 DataField 都算） */
export function fieldUsers(root: Widget, components: Component[]): Map<string, FieldUser[]> {
  const out = new Map<string, FieldUser[]>()
  const add = (key: string, u: FieldUser) => out.set(key, [...(out.get(key) ?? []), u])
  const trees = [{ in: '', root }, ...components.map((c) => ({ in: c.Name, root: c.Root }))]
  for (const tr of trees)
    walk(tr.root, (w) => {
      const label = `${tr.in ? `${tr.in} / ` : ''}${w.Name}`
      const legacy = String(w.Properties?.[DATA_FIELD_PROP] ?? '')
      if (legacy) add(legacy, { tree: tr.in, id: w.id, label, prop: bindTargets(w.Type)[0]?.prop ?? '' })
      for (const [prop, key] of Object.entries(bindMap(w) ?? {})) add(key, { tree: tr.in, id: w.id, label, prop })
    })
  return out
}
