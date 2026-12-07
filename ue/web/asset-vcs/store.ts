import { useEffect, useSyncExternalStore } from 'react'
import type { VcsPendingFile, VcsPendingView } from '../../server/vcs-pending.ts'
import { pget } from '../api.ts'
import { useUe } from '../ctx.tsx'

export type { VcsPendingFile, VcsPendingView }

/**
 * 资源页左栏「版本管理」的数据（效果图 designs/UE资源页版本管理改动-效果图）：版本管理里没提交的改动，
 * 左栏列表、资源头的「改动」页（库里 → 磁盘上）共用一份。
 * 不轮询（面板规则：实时数据用推送）：进资源页、换项目、「当前修改」的数字变了（多半刚保存 / 签出过）、
 * 浏览器窗口切回来（用户可能刚在 P4V 里提交或移动了变更列表）、点刷新时重读
 */
interface State {
  pid: string
  view?: VcsPendingView
  loading: boolean
  error: string
  /** 整块展开 */
  open: boolean
  /** 收起的分组（变更列表号 / staged…） */
  folded: string[]
}

let st: State = { pid: '', loading: false, error: '', open: true, folded: [] }
const subs = new Set<() => void>()
const set = (p: Partial<State>) => {
  st = { ...st, ...p }
  for (const f of subs) f()
}
const subscribe = (f: () => void) => {
  subs.add(f)
  return () => {
    subs.delete(f)
  }
}

// 同一轮里好几处挂着 useVcsPending（左栏、资源头）：同一个 key 只发一次
let fetched = ''
let nonce = 0
let seq = 0

function load(pid: string) {
  const my = ++seq
  set({ loading: true })
  pget<VcsPendingView>(pid, 'vcs-pending').then(
    (view) => my === seq && set({ view, loading: false, error: '' }),
    // 问不到（P4 没登录、连不上）：留着上一次的列表，把原因写在标题行下面
    (e: Error) => my === seq && set({ loading: false, error: e.message }),
  )
}

export function useVcsPending() {
  const { project, badges } = useUe()
  const s = useSyncExternalStore(subscribe, () => st)
  const key = `${project.id}|${badges?.dirty ?? ''}|${nonce}`
  useEffect(() => {
    if (fetched === key) return
    fetched = key
    if (st.pid !== project.id) set({ pid: project.id, view: undefined, error: '', folded: [] })
    load(project.id)
  }, [key, project.id])
  // 窗口切回来时重读：在 P4V 里提交、移动变更列表后回到面板，列表跟上。30 秒内只读一次
  useEffect(() => {
    let last = Date.now()
    const onFocus = () => {
      if (Date.now() - last < 30_000) return
      last = Date.now()
      reloadVcs()
    }
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [])
  return s.pid === project.id ? s : { ...s, view: undefined, error: '' }
}

export function reloadVcs() {
  nonce += 1
  fetched = ''
  if (st.pid) load(st.pid)
}

export const setVcsOpen = (open: boolean) => set({ open })
export const toggleVcsGroup = (id: string) =>
  set({ folded: st.folded.includes(id) ? st.folded.filter((x) => x !== id) : [...st.folded, id] })
export const foldOtherGroups = (id: string) =>
  set({ folded: (st.view?.groups ?? []).map((g) => g.id).filter((x) => x !== id) })

/** 这个资源在版本管理的改动里：哪一组、哪一行、比库里哪一版 */
export interface VcsEntry {
  file: VcsPendingFile
  group: VcsPendingView['groups'][number]
  vcs: VcsPendingView['vcs']
  base: string
}

// 包路径 → 条目：每次换了 view 才重建，useSyncExternalStore 拿到的是同一个对象，不会每次渲染都当成变了
let entries = new Map<string, VcsEntry>()
let entriesOf: VcsPendingView | undefined

function entryOf(pkg: string): VcsEntry | undefined {
  const v = st.view
  if (!v || !pkg) return undefined
  if (entriesOf !== v) {
    entriesOf = v
    entries = new Map()
    for (const group of v.groups)
      for (const file of group.files)
        // Git 里同一个文件可以同时在「已暂存」和「未暂存」：取第一组
        if (!entries.has(file.pkg)) entries.set(file.pkg, { file, group, vcs: v.vcs, base: v.base ?? '' })
  }
  return entries.get(pkg)
}

/** 资源头、「改动」页用：这个包在不在版本管理的改动里 */
export function useVcsEntry(pkg: string) {
  return useSyncExternalStore(subscribe, () => entryOf(pkg))
}
