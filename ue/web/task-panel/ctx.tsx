import { createContext, useContext, useMemo, type ReactNode } from 'react'
import type { Target, UeProject } from '../../server/types.ts'
import { get, pget, ppost, useLoad } from '../api.ts'
import { Ctx, type Badges, type UeCtx } from '../ctx.tsx'
import { h } from '../host.ts'
import type { useOverviewData } from '../sections/overview/use-overview-data.ts'
import { useUeState } from '../state-feed.ts'

const noop = () => undefined

/**
 * 对话右栏「UE」页签的上下文：右栏不在 UE 页里，没有 UePage 给的 useUe()，概览、选中、常用这些组件都要它。
 * 这里按对话所在的项目拼一份（和 AssetFile 弹窗同一个做法）：状态走推送（useUeState），徽标 5 秒一次、带概览那几项；
 * 「跳到某个分区」打开 UE 页
 */
export function TaskUeProvider({ projectId, children }: { projectId: string; children: (ok: boolean) => ReactNode }) {
  const { hooks } = h()
  const nav = hooks.useNav()
  const projects = useLoad(() => get<{ projects: UeProject[] }>('/projects').then((r) => r.projects), [])
  const project = projects.data?.find((p) => p.id === projectId)
  const state = useUeState(projectId)
  const badges = useLoad(() => pget<Badges>(projectId, 'badges?overview=1'), [projectId], 5000)
  const target = useMemo<Target>(
    () => ({ instance: project?.target.kind || undefined, world: project?.target.world }),
    [project?.target.kind, project?.target.world],
  )
  const ctx = useMemo<UeCtx | null>(
    () =>
      project
        ? {
            project,
            state: state.data,
            reload: () => {
              void state.reload()
              void projects.reload()
            },
            target,
            // 右栏没有选目标的地方：选了也照 UE 页一样记进项目登记
            setTarget: (_p, kind, world) => void ppost(project.id, 'settings', { target: { kind, world } }),
            section: 'task',
            sub: '',
            go: (section, sub) =>
              nav.go({
                page: 'plugin',
                id: 'ue',
                sub: 'main',
                msg: [project.id, section, sub ?? ''].map(encodeURIComponent).join('/').replace(/\/+$/, ''),
              }),
            badges: badges.data,
            reloadBadges: () => void badges.reload(),
            openShot: noop,
            openJump: noop,
            setWide: noop,
          }
        : null,
    // nav、reload 每次渲染都是新的，按数据变化重建就够
    // oxlint-disable-next-line react-hooks/exhaustive-deps
    [project, state.data, target, badges.data],
  )
  if (!ctx) return <>{children(false)}</>
  return <Ctx.Provider value={ctx}>{children(true)}</Ctx.Provider>
}

/** 各块共用的这一份：对话 id、概览那套数据（操作记录、测试、需要你处理）、发给本对话 */
export interface TaskPanelData {
  taskId: string
  data: ReturnType<typeof useOverviewData>
  /** 插进这个对话的输入框；旧面板没有「发给对话」时为空 */
  send?: (text: string) => void
}

export const TaskData = createContext<TaskPanelData | null>(null)

export function useTaskData() {
  const c = useContext(TaskData)
  if (!c) throw new Error('useTaskData 只能在对话右栏的 UE 页签里用')
  return c
}
