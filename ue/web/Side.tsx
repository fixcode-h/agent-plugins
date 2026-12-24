import { ChevronDown, Plus } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { ProjectState, UeProject } from '../server/types.ts'
import { ppost } from './api.ts'
import { busyConn } from './busy/busy.tsx'
import { useUe } from './ctx.tsx'
import { GamepadIcon } from './icon.tsx'
import { h, t } from './host.ts'
import { Confirm } from './ui.tsx'

/**
 * 概览页头的项目卡（ProjectCard）和目标小块（nav/TargetChips.tsx）共用的数据：连接状态一句话、后台编辑器的启停。
 * 左边的分区导航在 nav/RailLayout.tsx
 */

const VCS_NAME: Record<string, string> = { git: 'Git', p4: 'Perforce', svn: 'SVN' }

/** 项目卡：名字 + 版本 · 代码 · 版本管理，点开换项目或添加 */
export function ProjectCard({
  list,
  onPick,
  onAdd,
}: {
  list: UeProject[]
  onPick: (id: string) => void
  onAdd: () => void
}) {
  const { project } = useUe()
  const { cn } = h()
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const off = (e: MouseEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false)
    }
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false)
    document.addEventListener('mousedown', off)
    document.addEventListener('keydown', esc)
    return () => {
      document.removeEventListener('mousedown', off)
      document.removeEventListener('keydown', esc)
    }
  }, [open])
  const meta = (p: UeProject) =>
    [`UE ${p.engine.version || '?'}`, p.cpp ? 'C++' : t('纯蓝图'), VCS_NAME[p.vcs]].filter(Boolean).join(' · ')
  return (
    <div ref={box} className="ue:relative">
      <button
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={t('UE 项目')}
        onClick={() => setOpen((o) => !o)}
        className="ue:flex ue:w-full ue:cursor-pointer ue:items-center ue:gap-2.5 ue:rounded-xl ue:border ue:border-line ue:bg-card ue:px-2.5 ue:py-2 ue:text-left ue:shadow-card ue:hover:border-line-strong"
      >
        <span className="ue:flex ue:h-8 ue:w-8 ue:shrink-0 ue:items-center ue:justify-center ue:rounded-lg ue:bg-fg ue:text-bg">
          <GamepadIcon className="ue:h-4 ue:w-4" />
        </span>
        <span className="ue:min-w-0 ue:flex-1">
          <span className="ue:block ue:truncate ue:text-body ue:font-medium ue:text-fg">{project.name}</span>
          <span className="ue:block ue:truncate ue:text-caption ue:text-subtle">{meta(project)}</span>
        </span>
        <ChevronDown className="ue:h-3.5 ue:w-3.5 ue:shrink-0 ue:text-subtle" />
      </button>
      {open && (
        <ul
          role="listbox"
          className="ue:absolute ue:inset-x-0 ue:top-full ue:z-30 ue:mt-1 ue:flex ue:flex-col ue:gap-0.5 ue:rounded-xl ue:border ue:border-line ue:bg-card ue:p-1 ue:shadow-pop"
        >
          {list.map((p) => (
            <li key={p.id}>
              <button
                type="button"
                role="option"
                aria-selected={p.id === project.id}
                onClick={() => {
                  setOpen(false)
                  onPick(p.id)
                }}
                className={cn(
                  'ue:flex ue:w-full ue:cursor-pointer ue:flex-col ue:rounded-lg ue:px-2.5 ue:py-1.5 ue:text-left ue:hover:bg-hover',
                  p.id === project.id && 'ue:bg-sel',
                )}
              >
                <span className="ue:truncate ue:text-body ue:text-fg">{p.name}</span>
                <span className="ue:truncate ue:text-caption ue:text-subtle">{meta(p)}</span>
              </button>
            </li>
          ))}
          <li className="ue:mt-0.5 ue:border-t ue:border-line ue:pt-0.5">
            <button
              type="button"
              onClick={() => {
                setOpen(false)
                onAdd()
              }}
              className="ue:flex ue:h-8 ue:w-full ue:cursor-pointer ue:items-center ue:gap-2 ue:rounded-lg ue:px-2.5 ue:text-body ue:text-muted ue:hover:bg-hover ue:hover:text-fg"
            >
              <Plus className="ue:h-3.5 ue:w-3.5" /> {t('添加 UE 项目')}
            </button>
          </li>
        </ul>
      )}
    </div>
  )
}

/** 连接状态一句话（概览的目标小块、「UE 插件」页共用） */
export function connLine(s: ProjectState | undefined) {
  if (!s) return { tone: 'muted' as const, text: t('检测中…') }
  const live = s.instances.filter((i) => i.kind !== 'background')
  if (!s.bridge) return { tone: 'warn' as const, text: t('还没装桥接插件') }
  // 编辑器进程在却没名片：不说「UE 没在运行」，免得人去起后台编辑器（用户 2026-11-24）
  if (!live.length && s.unlinkedEditor)
    return { tone: 'warn' as const, text: t('编辑器开着 · 没连上 UELink'), unlinked: s.unlinkedEditor }
  if (!live.length) return { tone: 'muted' as const, text: t('UE 没在运行') }
  // 忙着的（同步加载等，进程活着只是不回应）不算连不上，单独显示
  const bad = live.filter((i) => !i.online && !i.busy)
  if (bad.length) return { tone: 'danger' as const, text: t('{n} 个进程连不上', { n: bad.length }) }
  const busy = busyConn(s)
  if (busy) return busy
  // UELink 2.7：连上了但编辑器还没就绪（主窗口没出来、在扫资源），读写可能卡住或拿到不全的结果
  if (live.some((i) => i.online && i.ready === false)) return { tone: 'warn' as const, text: t('编辑器启动中…') }
  return { tone: 'ok' as const, text: t('已连接') }
}

/**
 * 后台编辑器（编辑器没开时读资源、AssetForge 导入导出用的不开窗口的编辑器）的状态和启停，目标小块上的「后台」用：
 * 在跑就让人看得见、能手动关（用户 2026-11-15）；默认不自动起（用户 2026-11-16），要读资源时自己点。
 * 不该提示时返回 undefined：编辑器开着时读写都走它，不提示起后台；没装桥接时起了也连不上；开了自动启动也不提示
 */
export function useBackgroundCtl() {
  const { project, state, reload } = useUe()
  const [busy, setBusy] = useState(false)
  // 里面有没保存的：列出来再问一次
  const [unsaved, setUnsaved] = useState<string[]>()
  const bg = state?.background
  if (!bg || !state) return undefined
  // 编辑器开着只是没连上也算：不给「启动后台编辑器」（两个进程开同一个项目会抢文件，起了也会被拦）
  const live = state.instances.some((i) => i.kind !== 'background') || !!state.unlinkedEditor
  const idle = !bg.running && !bg.starting && !bg.error && !bg.note
  if (idle && (bg.auto || live || !state.bridge)) return undefined
  const act = (action: 'start' | 'stop', discard = false) => {
    setBusy(true)
    setUnsaved(undefined)
    void ppost<{ unsaved?: string[] }>(project.id, 'background', { action, discard })
      .then((r) => r.unsaved?.length && setUnsaved(r.unsaved))
      .catch((e: Error) => h().toast.error(e.message))
      .finally(() => {
        setBusy(false)
        reload()
      })
  }
  const dialog = (
    <Confirm
      open={!!unsaved}
      title={t('后台编辑器里有 {n} 个资源没保存，还要关吗？', { n: unsaved?.length ?? 0 })}
      okText={t('丢掉改动并关闭')}
      danger
      onOk={() => act('stop', true)}
      onCancel={() => setUnsaved(undefined)}
    >
      <ul className="ue:flex ue:max-h-64 ue:flex-col ue:gap-1 ue:overflow-y-auto ue:font-mono ue:text-footnote">
        {(unsaved ?? []).map((x) => (
          <li key={x} className="ue:break-all">
            {x}
          </li>
        ))}
      </ul>
      <p className="ue:mt-2 ue:text-footnote ue:text-subtle">
        {t('要留下就先取消，到「资源」页左栏「当前修改」里保存。')}
      </p>
    </Confirm>
  )
  return { bg, busy, live, act: (action: 'start' | 'stop') => act(action), dialog }
}
