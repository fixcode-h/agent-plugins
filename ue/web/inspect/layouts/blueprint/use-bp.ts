import { useEffect, useMemo, useRef } from 'react'
import { op, useLoad } from '../../../api.ts'
import { loadBlueprintComps, withOrphans } from '../../../bp-comps.ts'
import type { Comp } from '../../../CompTree.tsx'
import { useUe } from '../../../ctx.tsx'
import { useTargetInfo } from '../../../ui.tsx'
import type { BpOutline } from './model.ts'

export interface BpData {
  /** 组件树：undefined 还没读回来，null 不是 Actor 蓝图（函数库、动画蓝图）或读不了 */
  comps: Comp[] | null | undefined
  outline?: BpOutline
  outlineError: string
  /** UE 连上了（编辑器或后台编辑器）：没连上时视口、图表给出原因和「启动 UE」 */
  online: boolean
  /** 编辑器没开、是从磁盘上的文件直接读的（只读，只有改过的值）：页头标出来，note 是限制说明 */
  fromFile?: string
  /** 组件树读回来就算完（改继承来的组件后要等它换出自己那份），大纲跟着在后面读 */
  reload: () => Promise<unknown>
}

/**
 * 蓝图布局的数据：组件树（components，旧桥接用 bp.outline 补，bp-comps.ts）和大纲（bp.outline：图、变量、分发器）。
 * 两个都按资源路径缓存（切视图、切回来不重读）；切资源时旧数据不拿来用（按 path 对一下）
 */
export function useBpData(path: string): BpData {
  const { project, state } = useUe()
  const { inst } = useTargetInfo()
  const comps = useLoad(
    () => loadBlueprintComps(project.id, path).then((items) => ({ path, items })),
    [project.id, path],
    0,
    `${project.id}/assetview/comps`,
  )
  const outline = useLoad(
    () => op<BpOutline>(project.id, 'bp.outline', { path }, undefined, 120000).then((o) => ({ path, o })),
    [project.id, path],
    0,
    `${project.id}/bp/outline`,
  )
  // 编辑器没开时服务端直接读文件（offline + note），有数据就当连上了，各块照常显示
  const o = outline.data?.path === path ? outline.data.o : undefined
  const fromFile = o?.offline ? (o.note ?? '') || ' ' : undefined
  const online = !!inst?.online || !!state?.background.running || !!fromFile
  const items = comps.data?.path === path ? comps.data.items : undefined
  const own = o?.components
  const all = useMemo(() => items && withOrphans(items, own), [items, own])
  return {
    comps: all,
    outline: o,
    outlineError: outline.error ?? '',
    online,
    fromFile,
    reload: () => {
      void outline.reload()
      return comps.reload()
    },
  }
}

/**
 * 树上选中的组件。继承来的组件第一次改完，模板从父蓝图那份换成当前蓝图自己的，路径变了、名字没变：
 * 按名字接着选中，不然右栏会跳回类默认值。真没了（在 UE 里删掉、切资源）才回到资源本身
 */
export function usePickedComp(comps: BpData['comps'], comp: string, onComp: (path: string) => void) {
  // 见过的路径 → 名字：后退回到旧路径时也认得出是哪个组件
  const names = useRef(new Map<string, string>())
  for (const c of comps ?? []) names.current.set(c.path, c.name)
  const picked =
    comps?.find((c) => c.path === comp) ?? (comp ? comps?.find((c) => c.name === names.current.get(comp)) : undefined)
  useEffect(() => {
    if (comp && comps !== undefined && picked?.path !== comp) onComp(picked?.path ?? '')
    // 只在组件读回来时判断
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [comps])
  return picked
}
