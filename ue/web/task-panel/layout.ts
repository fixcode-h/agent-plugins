import { local, usePrefsVersion } from '@panel/web/src/lib/prefs/index'
import { TASK_BLOCKS, type TaskBlockDef } from './blocks.ts'

/**
 * 对话右栏「UE」页签的布局（本机偏好，设置 → 外观 →「界面状态」里随「UE 页的折叠、页签和筛选」一起重置）：
 * 显示哪些块、顺序、刚打开时展开还是折起（设置页「对话右栏」改这一份）；
 * 用户在右栏里点开 / 折起某块另记一份，盖过默认，所有对话共用（换个对话不用重新折）
 */
const LAYOUT_KEY = 'ue:task-panel:layout'
const OPEN_KEY = 'ue:task-panel:open'

export interface BlockPref {
  id: string
  on: boolean
  /** 默认展开（用户还没在右栏里点过时） */
  open: boolean
}

/** 存的顺序里没有的块（插件新加的）按注册表的位置补进去；注册表里没了的丢掉 */
export function mergeLayout(saved: BlockPref[] | undefined, defs: readonly TaskBlockDef[]): BlockPref[] {
  const known = new Map(defs.map((d) => [d.id, d]))
  const out = (saved ?? []).filter((p) => known.has(p.id))
  const have = new Set(out.map((p) => p.id))
  defs.forEach((d, i) => {
    if (have.has(d.id)) return
    const fresh = { id: d.id, on: d.on !== false, open: d.open }
    // 插到注册表里排在它前面那一块的后面，没有就放最前
    const prev = defs
      .slice(0, i)
      .reverse()
      .find((x) => have.has(x.id))
    const at = prev ? out.findIndex((p) => p.id === prev.id) + 1 : 0
    out.splice(at, 0, fresh)
    have.add(d.id)
  })
  return out
}

export function readLayout(): BlockPref[] {
  return mergeLayout(local.json<BlockPref[] | undefined>(LAYOUT_KEY, undefined), TASK_BLOCKS)
}

export function saveLayout(list: BlockPref[] | undefined) {
  if (list) local.setJson(LAYOUT_KEY, list)
  else local.remove(LAYOUT_KEY)
}

/** 右栏和设置页都用：本机偏好变了（另一处改了、重置了）跟着重读 */
export function useLayout() {
  usePrefsVersion()
  return readLayout()
}

/** 某块现在展开没有：右栏里点过的为准，没点过用布局里的默认 */
export function useBlockOpen(pref: BlockPref): [boolean, (open: boolean) => void] {
  usePrefsVersion()
  const map = local.json<Record<string, boolean>>(OPEN_KEY, {})
  const open = map[pref.id] ?? pref.open
  return [open, (v) => local.setJson(OPEN_KEY, { ...local.json<Record<string, boolean>>(OPEN_KEY, {}), [pref.id]: v })]
}

/** 设置页改了「默认展开」：右栏里点过的那块也跟着改，不然改了看不出效果 */
export function forgetOpen(id: string) {
  const map = local.json<Record<string, boolean>>(OPEN_KEY, {})
  if (!(id in map)) return
  delete map[id]
  local.setJson(OPEN_KEY, map)
}
