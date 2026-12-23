import { useEffect, useSyncExternalStore } from 'react'
import { onReconnect } from '../../../../sdk/reconnect.ts'
import type { BuildSummary, ChangedFile } from '../../../server/lua-build/changes.ts'
import type { ToolBrief } from '../../../server/lua-build/launch.ts'
import type { LegacyLuaBuild } from '../../../server/lua-build/store.ts'
import type { LuaBuildConfig, LuaBuildError, LuaBuildRun } from '../../../server/types.ts'
import { pget, ppost } from '../../api.ts'
import { useUe } from '../../ctx.tsx'
import { h, t } from '../../host.ts'

/**
 * Lua 编译的网页状态（服务端 server/lua-build/）。页头的「增量编译 · N」「全编译」按钮和「编译」页签都要用，
 * 放进模块级的小仓库：一个项目一份，接口取一次，之后靠推送（事件 ue-lua-build）追加输出，不轮询；
 * 推送断过又连上时重取一次快照，不然编译早就结束了还显示「编译中」。
 */
export interface BuildCurrent extends LuaBuildRun {
  lines: string[]
  droppedLines: number
}

export interface BuildSnap {
  config: LuaBuildConfig
  /** 团队共用的那份设置写在哪（项目文档根的 AgentPanel/UE/lua-build.json） */
  sharedFile?: string
  /** 两个按钮能选的项目工具（/createtool 做的）；error 是读不到（目录没权限之类） */
  tools?: { tools: ToolBrief[]; broken: { file: string; error: string }[]; dir?: string; error?: string }
  /** 以前配过的两条命令行：不再执行，提示做成工具时带上 */
  legacy?: LegacyLuaBuild
  scriptDirExists: boolean
  changes: {
    files: ChangedFile[]
    total: number
    baseline: number | null
    last: { full?: BuildSummary; incremental?: BuildSummary }
    p4Error?: string
  }
  current?: BuildCurrent
}

interface Entry {
  snap?: BuildSnap
  error?: string
  loading?: boolean
  /** 加载途中又来了接不上的推送：加载完再取一次 */
  stale?: boolean
  /** 推送断过、这个项目当时没在看：下次打开时重取，不拿断开前的那份 */
  missed?: boolean
  /** 正在看这个项目的组件数 */
  users: number
  /** 增量编译时勾掉不编的文件 */
  skipped: Set<string>
}

const MAX_LINES = 5000
const byProject = new Map<string, Entry>()
const subs = new Set<() => void>()
let version = 0

const entry = (id: string) => {
  let e = byProject.get(id)
  if (!e) byProject.set(id, (e = { skipped: new Set(), users: 0 }))
  return e
}

function emit() {
  version++
  for (const f of subs) f()
}

const subscribe = (f: () => void) => {
  subs.add(f)
  return () => void subs.delete(f)
}

export async function loadBuild(projectId: string): Promise<void> {
  const e = entry(projectId)
  if (e.loading) {
    e.stale = true
    return
  }
  e.loading = true
  e.stale = false
  e.missed = false
  emit()
  try {
    e.snap = await pget<BuildSnap>(projectId, 'lua-build')
    e.error = undefined
  } catch (err) {
    e.error = (err as Error).message
    // 手上的还是旧的：下次打开时再取
    e.missed = true
  } finally {
    e.loading = false
    emit()
  }
  if (e.stale) return loadBuild(projectId)
}

/** 只重取工具列表（编译页、设置页打开时）：对话里刚用 /createtool 做好的工具回来就能选 */
export async function loadTools(projectId: string): Promise<void> {
  const e = entry(projectId)
  const tools = await pget<BuildSnap['tools']>(projectId, 'lua-build/tools').catch((err: Error) => ({
    tools: [],
    broken: [],
    error: err.message,
  }))
  if (!e.snap) return
  e.snap = { ...e.snap, tools }
  emit()
}

interface PushData {
  project: string
  id: string
  /** 这批输出从第几行起（从 0 数） */
  from: number
  lines: string[]
  errors: LuaBuildError[]
  run?: LuaBuildRun
}

let listening = false
/** 推送只订一次（页头和页签都挂着也不重复追加） */
function listen() {
  if (listening) return
  listening = true
  h().events.on('ue-lua-build', (raw) => {
    const d = raw as PushData
    const e = byProject.get(d?.project)
    if (!e?.snap) return
    const cur = e.snap.current
    // 不是网页上正看着的这次（Agent 起的、别的标签页起的）：重取一次接上
    if (!cur || cur.id !== d.id) return void loadBuild(d.project)
    const have = cur.droppedLines + cur.lines.length
    // 中间漏了一批（推送断过）：重取一次；重叠的部分（刚取过快照）跳过
    if (d.from > have) return void loadBuild(d.project)
    const lines = cur.lines.concat(d.lines.slice(have - d.from))
    const drop = Math.max(0, lines.length - MAX_LINES)
    e.snap = {
      ...e.snap,
      current: {
        ...cur,
        ...(d.run ?? {}),
        errors: d.errors,
        lines: drop ? lines.slice(drop) : lines,
        droppedLines: cur.droppedLines + drop,
      },
    }
    emit()
    // 编完了：改过的文件、上次编译的记录都变了
    if (d.run && d.run.status !== 'running') void loadBuild(d.project)
  })
  // 断开期间的输出和结束状态不会补推；输出也会在下一批对不上行号时重取，但编译要是已经结束就没有下一批了
  onReconnect(h().events, () => {
    for (const [id, e] of byProject)
      if (e.users) void loadBuild(id)
      else e.missed = true
  })
}

/** 开始看这个项目的编译状态：第一次看、或者没在看的时候推送断过就取一次；返回「不看了」 */
export function watchBuild(projectId: string) {
  listen()
  const e = entry(projectId)
  e.users++
  if ((!e.snap || e.missed) && !e.loading) void loadBuild(projectId)
  return () => void e.users--
}

/** 现在手上的这一份（组件里用 useLuaBuild） */
export const buildEntry = (projectId: string): Readonly<Entry> => entry(projectId)

/** 取这个项目的编译状态；第一次用到时加载 */
export function useLuaBuild(projectId: string) {
  useSyncExternalStore(subscribe, () => version)
  useEffect(() => watchBuild(projectId), [projectId])
  const e = entry(projectId)
  const files = e.snap?.changes.files ?? []
  const picked = files.filter((f) => !e.skipped.has(f.path)).map((f) => f.path)
  return {
    ...e,
    picked,
    running: e.snap?.current?.status === 'running',
    toggle(path: string, on: boolean) {
      if (on) e.skipped.delete(path)
      else e.skipped.add(path)
      emit()
    },
    reload: () => loadBuild(projectId),
    async start(mode: 'full' | 'incremental') {
      await ppost(projectId, 'lua-build/run', { mode, ...(mode === 'incremental' ? { files: picked } : {}) })
      // 推送可能比这个回复先到：不自己拼，重取一次快照，之后的推送按行号接上
      await loadBuild(projectId)
    },
    stop: () => ppost(projectId, 'lua-build/stop'),
    open: (file: string, line: number) => ppost(projectId, 'lua-build/open', { file, line }),
  }
}

/** 「编译」页签上的标记：编译中显示「…」，上次失败显示错误数（加提示点） */
export function useBuildBadge() {
  const { project } = useUe()
  const cur = useLuaBuild(project.id).snap?.current
  if (cur?.status === 'running') return { text: '…', hint: t('编译中') }
  if (cur?.status === 'failed')
    return { text: String(cur.errors.length || '!'), tone: 'danger' as const, hint: t('上次编译失败') }
  return undefined
}
