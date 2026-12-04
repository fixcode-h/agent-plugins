import { ExternalLink, ShieldCheck } from 'lucide-react'
import { Fragment, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { useUe } from './ctx.tsx'
import { h, t } from './host.ts'
import { RunBar } from './sections/RunBar.tsx'
import { UndoAllConfirm } from './sections/overview/Readouts.tsx'
import { useOverviewData } from './sections/overview/use-overview-data.ts'
import { TASK_BLOCKS, type TaskBlockDef } from './task-panel/blocks.ts'
import { TaskData, TaskUeProvider } from './task-panel/ctx.tsx'
import { useBlockOpen, useLayout, type BlockPref } from './task-panel/layout.ts'
import { Badge, Dot, kindLabel, worldLabel } from './ui.tsx'
import { Skeleton } from '@panel/web/src/components/ui/motion/index'

/** 右栏宽过这个值时块排成两列（对话右栏能拖到九百多像素宽，一列太空） */
const TWO_COLS = 640

/**
 * 对话右栏的「UE」页签（设计稿 designs/对话右栏UE面板-设计稿.md，方案 A）：顶上固定目标和运行控制，
 * 下面按块注册表（task-panel/blocks.ts）一块块排，每块能折起成一行摘要；显示哪些、顺序、默认展开在
 * 「权限与设置 → 对话右栏」里调（本机偏好）。宽的时候分两列，窄的时候一列
 */
export function TaskPanel({ taskId, projectId }: { taskId: string; projectId: string }) {
  return (
    <TaskUeProvider projectId={projectId}>
      {(ok) =>
        ok ? (
          <Loaded taskId={taskId} />
        ) : (
          <Skeleton rows={4} rowHeight={32} tag={false} sub={false} label={t('读取中…')} className="ue:p-2" />
        )
      }
    </TaskUeProvider>
  )
}

function Loaded({ taskId }: { taskId: string }) {
  const ue = useUe()
  const { project } = ue
  const { hooks } = h()
  // 「发给对话」直接放进这个对话的输入框，不弹「发给哪个对话」；钩子有没有在面板加载后不会变，条件调用不打乱钩子顺序
  const toChat = (hooks.useToChat ?? (() => undefined))()
  const send = toChat ? (text: string) => toChat({ projectId: project.id, taskId, text }) : undefined
  const data = useOverviewData(ue, send)
  const layout = useLayout().filter((p) => p.on)
  const boxRef = useRef<HTMLDivElement>(null)
  const width = useWidth(boxRef)
  const defs = new Map(TASK_BLOCKS.map((d) => [d.id, d]))
  const shown = layout.flatMap((p) => {
    const def = defs.get(p.id)
    return def ? [{ pref: p, def }] : []
  })
  return (
    <TaskData.Provider value={{ taskId, data, send }}>
      <div ref={boxRef} className="ue:flex ue:h-full ue:flex-col ue:gap-3 ue:overflow-auto ue:p-4">
        <Head />
        {width >= TWO_COLS ? <TwoCols items={shown} /> : shown.map((x) => <BlockSlot key={x.def.id} {...x} />)}
      </div>
      <UndoAllConfirm
        open={data.confirmAll}
        count={ue.badges?.undoable ?? 0}
        onOk={() => void data.undoAll()}
        onCancel={() => data.setConfirmAll(false)}
      />
    </TaskData.Provider>
  )
}

/**
 * 两列：按顺序左右轮流放，占满一行的块（时间线、日志这类横向长的）单独一行、把前后隔开。
 * 不用 CSS 多栏：多栏按高度自动平衡，数据刷新时块会在两列之间跳
 */
function TwoCols({ items }: { items: { pref: BlockPref; def: TaskBlockDef }[] }) {
  const rows: ReactNode[] = []
  let pair: typeof items = []
  const flush = (key: string) => {
    if (!pair.length) return
    const cols = [pair.filter((_, i) => i % 2 === 0), pair.filter((_, i) => i % 2 === 1)]
    rows.push(
      <div key={key} className="ue:grid ue:grid-cols-2 ue:items-start ue:gap-3">
        {cols.map((c, i) => (
          <div key={i} className="ue:flex ue:min-w-0 ue:flex-col ue:gap-3">
            {c.map((x) => (
              <BlockSlot key={x.def.id} {...x} />
            ))}
          </div>
        ))}
      </div>,
    )
    pair = []
  }
  items.forEach((x, i) => {
    if (x.def.wide) {
      flush(`p${i}`)
      rows.push(<BlockSlot key={x.def.id} {...x} />)
    } else pair.push(x)
  })
  flush('end')
  return (
    <>
      {rows.map((r, i) => (
        <Fragment key={i}>{r}</Fragment>
      ))}
    </>
  )
}

function BlockSlot({ pref, def }: { pref: BlockPref; def: TaskBlockDef }) {
  const [open, setOpen] = useBlockOpen(pref)
  const Block = def.Block
  return <Block open={def.fold === false || open} onToggle={() => setOpen(!open)} />
}

/** 顶上固定的一块：项目名、实例（PID、世界）、开停 PIE 和编译（概览页头同一个 RunBar）、Agent 权限 */
function Head() {
  const { project, state, go } = useUe()
  const { ui } = h()
  const live = (state?.instances ?? []).filter((i) => i.kind !== 'background')
  const perms = state?.project.perms
  return (
    <section className="ue:flex ue:shrink-0 ue:flex-col ue:gap-2">
      <div className="ue:flex ue:items-center ue:gap-2">
        <span className="ue:min-w-0 ue:truncate ue:text-heading ue:font-medium ue:text-fg">
          {state?.project.name ?? project.name}
        </span>
        <ui.Button size="sm" variant="ghost" className="ue:ml-auto" onClick={() => go('overview')}>
          <ExternalLink className="ue:h-3.5 ue:w-3.5" /> {t('打开 UE 页')}
        </ui.Button>
      </div>
      <div className="ue:flex ue:flex-col ue:gap-2 ue:rounded-lg ue:border ue:border-line ue:bg-card ue:px-3 ue:py-2.5">
        {live.map((i) => (
          <div key={i.pid} className="ue:flex ue:min-w-0 ue:flex-wrap ue:items-center ue:gap-x-2 ue:gap-y-1">
            <span className="ue:flex ue:items-center ue:gap-2 ue:text-body ue:text-fg">
              <Dot tone={i.online ? 'ok' : 'danger'} /> {kindLabel(i.kind)}
            </span>
            <span className="ue:text-footnote ue:text-subtle">PID {i.pid}</span>
            {i.worlds.map((w) => (
              <Badge key={w.id} tone={w.type === 'PIE' ? 'accent' : 'muted'}>
                {worldLabel(w)}
              </Badge>
            ))}
          </div>
        ))}
        {state && !live.length && (
          <p className="ue:text-footnote ue:text-subtle">{t('UE 没在运行。Agent 读资源时会自动起后台编辑器')}</p>
        )}
        <div className="ue:flex ue:flex-wrap ue:items-center ue:gap-2">
          <RunBar />
        </div>
      </div>
      <button
        type="button"
        onClick={() => go('bridge')}
        title={t('在「权限与设置」里改')}
        className="ue:flex ue:cursor-pointer ue:items-center ue:gap-1.5 ue:self-start ue:text-footnote ue:text-subtle ue:hover:text-fg"
      >
        <ShieldCheck className="ue:h-3.5 ue:w-3.5" />
        {t('Agent 权限：运行时 {r} · 资源 {a}', {
          r: perms?.runtime === 'write' ? t('可写') : perms?.runtime === 'ask' ? t('写前问我') : t('只读'),
          a: perms?.asset === 'save' ? t('直接保存') : perms?.asset === 'ask' ? t('保存前问我') : t('只读'),
        })}
      </button>
    </section>
  )
}

/** 元素的宽度（右栏能拖宽拖窄）：ResizeObserver 跟着变 */
function useWidth(ref: { current: HTMLElement | null }) {
  const [w, setW] = useState(0)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    setW(el.clientWidth)
    const ro = new ResizeObserver(() => setW(el.clientWidth))
    ro.observe(el)
    return () => ro.disconnect()
  }, [ref])
  return w
}
