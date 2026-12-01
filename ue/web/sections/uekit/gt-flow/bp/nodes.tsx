import { memo, useState, type ReactNode } from 'react'
import { Handle, Position, type Node, type NodeProps } from '@xyflow/react'
import { CircleCheck, CircleX, LogIn, ScanSearch, ShieldCheck, StickyNote, Unlink } from 'lucide-react'
import { CountBadge } from '@panel/web/src/components/ui/count-badge'
import { h, t } from '../../../../host.ts'
import { BreakpointDot } from '../../gt-debug/BreakpointDot.tsx'
import { blockUi } from '../../gt-blocks/index.ts'
import { condLines, faceOf } from '../faces.tsx'
import { RUN_LOOK } from '../nodes/parts.tsx'
import { msText, type PhaseSum } from '../last-run.ts'
import { hookCount } from '../../../../../shared/gt-script/gm/hooks.ts'
import { HookLines } from '../../gt-gm/HookLines.tsx'
import { useBp } from './ctx.ts'
import { PHASE_META } from '../../gt-rows/PhaseHead.tsx'
import { EXIT_TONE, ExitRow, NodeBody, NodeCard, NodeHead, NodeTile, Pin } from './parts.tsx'
import type { BpNode, BpPin } from './graph.ts'

export type BpData = { node: BpNode }
type Props = NodeProps<Node<BpData>>

/** 子槽引脚上的字：是 / 否 / 每轮… */
function pinLabel(p: BpPin, action: string) {
  if (p.kind === 'then') return t('是')
  if (p.kind === 'else') return t('否')
  if (p.kind === 'elif') return t('否则如果 {n}', { n: (p.index ?? 0) + 1 })
  if (p.kind === 'do') return action === 'loop' ? t('每轮') : t('里面')
  return p.kind
}

/** 输出引脚：Alt 点一下断开后面那串（照蓝图） */
function OutPin({ node, pin, top, label }: { node: string; pin: BpPin; top?: number; label?: string }) {
  const exit = pin.kind !== 'next'
  const { editable, disconnect, linked } = useBp()
  const tip = editable ? t('拖到别的节点上连线，拖到空白处选节点；Alt 点一下断开') : undefined
  return (
    <Pin
      id={pin.id}
      side="out"
      exit={exit}
      top={top}
      linked={linked.has(`${node}:${pin.id}`)}
      editable={editable}
      title={label ? [label, tip].filter(Boolean).join('：') : tip}
      onMouseDownCapture={(e) => {
        if (!e.altKey || !editable) return
        e.stopPropagation()
        e.preventDefault()
        disconnect(pin.at)
      }}
    />
  )
}

function InPin({ node }: { node: string }) {
  const { editable, linked } = useBp()
  return <Pin id="in" side="in" top={HEAD_MID} linked={linked.has(`${node}:in`)} editable={editable} />
}

/** 头部引脚的高度：头部 40px 的正中 */
const HEAD_MID = 20

/** 头部右边的类型小字 */
const Kind = ({ children }: { children: ReactNode }) => (
  <span className="ue:shrink-0 ue:text-caption ue:text-subtle">{children}</span>
)

/** 子槽出口：一行一个，最后一行贴着卡片底的圆角 */
function Exits({ node, pins, action }: { node: string; pins: BpPin[]; action: string }) {
  return pins.map((p, i) => (
    <ExitRow key={p.id} label={pinLabel(p, action)} tone={EXIT_TONE[p.kind] ?? 'subtle'} last={i === pins.length - 1}>
      <OutPin node={node} pin={p} />
    </ExitRow>
  ))
}

/** 一步（叶子、块、折起来的段）：头部图标 + 名字 + 类型，下面内容区（细节、条件一行一项）；块的子槽一行一个出口 */
export const BpStepNode = memo(function BpStepNode({ data }: Props) {
  const n = data.node
  const { run, selected, picked, missing } = useBp()
  const { cn } = h()
  const step = n.step
  if (!step) return null
  const face = faceOf(step)
  const ui = blockUi(step.action)
  const st = run.steps[n.id.replace(/^~/, '')]
  const miss = !n.loose && !!missing?.has(n.id)
  // 「下一步 / 之后」都在头部右边，一直往右走直线；块的子槽（是 / 否 / 每轮…）一行一个排在下面，接到右下方，线不交叉
  const next = n.outs.find((p) => p.kind === 'next')
  const subs = n.outs.filter((p) => p.kind !== 'next')
  const disabled = step.disabled === true
  const lines =
    n.folded !== undefined
      ? [{ text: t('{n} 步 · 双击进入', { n: n.folded }) }]
      : [...(face.sub ? [{ text: face.sub }] : []), ...face.lines]
  return (
    <NodeCard
      id={n.id}
      tone={ui.tone}
      className={cn(
        st && !n.loose && RUN_LOOK[st.status],
        // 失败的那步要一眼看到（上次运行的报告也按这个标）
        st?.status === 'failed' && !n.loose && 'ue:ring-2 ue:ring-danger/70',
        (selected === n.id || picked?.has(n.id)) && 'ue:ring-2 ue:ring-accent',
        run.paused && run.at === n.id && 'ue:ring-2 ue:ring-warning',
        miss && 'ue:ring-2 ue:ring-warning/70',
        (disabled || n.loose) && 'ue:*:opacity-55',
        n.loose && 'ue:border-dashed',
      )}
    >
      <NodeHead divided={lines.length > 0}>
        <InPin node={n.id} />
        <BreakpointDot k={n.loose ? undefined : n.id} />
        <NodeTile icon={face.icon} tone={ui.tone} />
        <span className={cn('ue:min-w-0 ue:flex-1 ue:truncate ue:font-medium', disabled && 'ue:line-through')}>
          {face.title}
        </span>
        <Kind>{ui.title()}</Kind>
        {next && <OutPin node={n.id} pin={next} top={HEAD_MID} label={subs.length ? t('之后') : undefined} />}
      </NodeHead>
      <NodeBody lines={lines} extra={hookCount(step) ? <HookLines step={step} /> : undefined} />
      <Exits node={n.id} pins={subs} action={step.action} />
      {st?.status === 'failed' && !n.loose && (
        <div className="ue:absolute ue:-bottom-5 ue:left-0.5 ue:flex ue:items-center ue:gap-1 ue:whitespace-nowrap ue:text-caption ue:text-danger">
          <CircleX className="ue:h-3 ue:w-3" />
          {t('在这一步失败')}
        </div>
      )}
      {miss && st?.status !== 'failed' && (
        <div className="ue:absolute ue:-bottom-5 ue:left-0.5 ue:flex ue:items-center ue:gap-1 ue:whitespace-nowrap ue:text-caption ue:text-warning">
          <ScanSearch className="ue:h-3 ue:w-3" />
          {t('此刻找不到它的对象')}
        </div>
      )}
      {n.loose && (
        <div className="ue:absolute ue:-bottom-5 ue:left-0.5 ue:flex ue:items-center ue:gap-1 ue:whitespace-nowrap ue:text-caption ue:text-warning">
          <Unlink className="ue:h-3 ue:w-3" />
          {t('没连上，不会执行')}
        </div>
      )}
      {/* 上次运行的用时（全面审视 U3）：没在跑、这步有结果时写在节点右下方；失败的那步左下方已经写了「在这一步失败」 */}
      {!run.active && !n.loose && st?.ms !== undefined && st.status !== 'skipped' && (
        <div
          className={cn(
            'ue:absolute ue:right-0.5 ue:-bottom-5 ue:text-caption ue:tabular-nums',
            st.status === 'failed' ? 'ue:text-danger' : 'ue:text-subtle',
          )}
        >
          {msText(st.ms)}
        </div>
      )}
      <CountBadge corner count={n.loose ? 0 : (st?.runs ?? 0)} />
    </NodeCard>
  )
})

/** 事件节点：开始、准备、守护（蓝图的事件：圆图标、没有输入引脚，后面接要做的步骤） */
export const BpEventNode = memo(function BpEventNode({ data }: Props) {
  const n = data.node
  const { run, selected } = useBp()
  const { cn } = h()
  if (n.kind === 'guard') {
    const g = n.guard ?? {}
    const gid = typeof g.id === 'string' ? g.id : ''
    const count = gid ? (run.guards[gid] ?? 0) : 0
    const sel = n.guardPath ? selected === `guard:${n.guardPath.join('.')}` : false
    const lines = [
      ...condLines(g.on ?? g.when).map((l, i) => (i === 0 ? { ...l, text: t('当 {w}', { w: l.text }) } : l)),
      ...(n.global ? [{ text: t('运行设置里改') }] : []),
    ]
    return (
      <NodeCard
        id={n.id}
        tone="success"
        className={cn(
          sel && 'ue:ring-2 ue:ring-accent',
          run.guardActive === gid && gid && 'node-running ue:ring-1 ue:ring-run/60',
          g.disabled === true && 'ue:*:opacity-55',
        )}
      >
        <NodeHead divided={lines.length > 0}>
          <NodeTile icon={ShieldCheck} tone="success" round />
          <span className="ue:min-w-0 ue:flex-1 ue:truncate ue:font-medium">{String(g.name ?? '') || t('守护')}</span>
          <Kind>{n.global ? t('全局守护') : t('守护')}</Kind>
          {n.outs[0] && <OutPin node={n.id} pin={n.outs[0]} top={HEAD_MID} />}
        </NodeHead>
        <NodeBody lines={lines} />
        <CountBadge corner count={count} />
      </NodeCard>
    )
  }
  // 三段事件（预备 / 开始 / 结束）的名字、图标、颜色和列表、对话卡片同一份（gt-rows/PhaseHead.tsx）
  const phase = n.kind === 'setup' ? 'setup' : n.kind === 'teardown' ? 'teardown' : n.entry ? undefined : 'steps'
  const meta = phase && PHASE_META[phase]
  const Icon = meta ? meta.icon : LogIn
  const tone = meta ? meta.tone : 'success'
  // 上次运行这段的小结（全面审视 U3）：跑着时不画，免得和实时高亮混在一起
  const sum = phase && !run.active ? run.phases?.[phase] : undefined
  const label = meta
    ? meta.title()
    : pinLabel({ id: '', kind: n.entry!.kind, index: n.entry!.index, at: { slot: [], index: 0 } }, n.entry!.action)
  return (
    <div
      data-gt-node={n.id}
      title={meta?.hint()}
      className="ue:relative ue:flex ue:h-10 ue:items-center ue:gap-2 ue:rounded-full ue:bg-card ue:pr-4 ue:pl-2 ue:text-body ue:font-medium ue:text-fg ue:shadow-card"
      style={{ boxShadow: `0 0 0 1px color-mix(in oklab, var(--${tone}) 50%, transparent)` }}
    >
      <NodeTile icon={Icon} tone={tone} round />
      {label}
      {sum && <PhaseSumTag sum={sum} />}
      {n.outs[0] && <OutPin node={n.id} pin={n.outs[0]} top={HEAD_MID} />}
    </div>
  )
})

/** 注释框：一段说明，双击改字 */
export const BpNoteNode = memo(function BpNoteNode({ data }: Props) {
  const note = data.node.note
  const { editable, editNote } = useBp()
  const [editing, setEditing] = useState(false)
  if (!note) return null
  return (
    <div
      onDoubleClick={() => editable && setEditing(true)}
      className="ue:flex ue:min-h-12 ue:w-[240px] ue:gap-1.5 ue:rounded-xl ue:border ue:border-warning/40 ue:bg-warning/8 ue:p-2.5 ue:text-footnote ue:text-fg"
    >
      <StickyNote className="ue:mt-0.5 ue:h-3.5 ue:w-3.5 ue:shrink-0 ue:text-warning" />
      {editing ? (
        <textarea
          autoFocus
          defaultValue={note.text}
          rows={3}
          className="nodrag ue:min-w-0 ue:flex-1 ue:resize-none ue:bg-transparent ue:outline-none"
          onBlur={(e) => {
            setEditing(false)
            if (e.target.value !== note.text) editNote(note.id, e.target.value)
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') (e.target as HTMLTextAreaElement).blur()
          }}
        />
      ) : (
        <span className="ue:min-w-0 ue:flex-1 ue:whitespace-pre-wrap ue:break-words">
          {note.text || t('双击写说明')}
        </span>
      )}
    </div>
  )
})

/** 拖线到空白处松手、菜单还开着时，那根线的终点（看不见，只给线一个落脚的输入引脚；选完或取消就拿掉） */
const BpGhostNode = memo(function BpGhostNode() {
  return (
    <div className="ue:pointer-events-none ue:h-px ue:w-px">
      <Handle id="in" type="target" position={Position.Left} isConnectable={false} className="ue:!opacity-0" />
    </div>
  )
})

export const BP_NODE_TYPES = {
  ghost: BpGhostNode,
  step: BpStepNode,
  start: BpEventNode,
  setup: BpEventNode,
  teardown: BpEventNode,
  entry: BpEventNode,
  guard: BpEventNode,
  note: BpNoteNode,
}

/** 段起点胶囊上的上次运行小结：全过「✓ 3/3」，有失败「✗ 1 失败」 */
function PhaseSumTag({ sum }: { sum: PhaseSum }) {
  const { cn } = h()
  const bad = sum.failed > 0
  return (
    <span
      title={t('上次运行：{p}/{n} 步通过', { p: sum.passed, n: sum.total })}
      className={cn(
        'ue:flex ue:items-center ue:gap-0.5 ue:text-caption ue:font-normal ue:tabular-nums',
        bad ? 'ue:text-danger' : 'ue:text-success',
      )}
    >
      {bad ? <CircleX className="ue:h-3 ue:w-3" /> : <CircleCheck className="ue:h-3 ue:w-3" />}
      {bad ? t('{n} 失败', { n: sum.failed }) : `${sum.passed}/${sum.total}`}
    </span>
  )
}
