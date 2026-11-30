import { memo, useState } from 'react'
import { BaseEdge, EdgeLabelRenderer, getBezierPath, type Edge, type EdgeProps } from '@xyflow/react'
import { Plus, X } from 'lucide-react'
import { h, t } from '../../../../host.ts'
import { callCopy } from '../../gt-edit/call-copy.ts'
import { canDrop, readDrop, wantsCopy } from '../dnd.ts'
import { useBp } from './ctx.ts'
import type { BpEdge } from './graph.ts'

/** head：从事件节点（开始、预备、结束、守护、子图里的入口）出来的线，起点没有运行状态 */
export type BpEdgeData = { edge: BpEdge; head?: boolean }

const STROKE = { idle: 'var(--muted)', run: 'var(--run)', done: 'var(--success)' }

/**
 * 运行中的线（用户 2026-11-30：连线流动，一眼看出跑到哪）：
 * - run：接到「跑到哪」那个节点的线，青色、流动的虚线（面板的 .edge-active，设置 → 组件「流程图运行连线」可调）；
 * - done：走过的路（终点进去过，起点也进去过或是事件节点），绿色；设置里开了「走过的线也流动」时慢慢流；
 * - 其余灰。暂停时那根线不流动，只上色
 */
function useTone(from: string, to: string, head?: boolean) {
  const { run, runAt } = useBp()
  const went = (k: string) => !!run.steps[k.replace(/^~/, '')]
  if (run.active && runAt === to && (head || went(from))) return 'run'
  if (went(to) && (head || went(from))) return 'done'
  return 'idle'
}

/**
 * 执行线：蓝图那样的曲线。鼠标移上去中间出「+」（点了弹节点菜单插在这里，也能把节点、脚本拖上来松手）和「✕」（断开）
 */
export const BpEdgeView = memo(function BpEdgeView(p: EdgeProps<Edge<BpEdgeData>>) {
  const e = p.data!.edge
  const { editable, insertAt, disconnect, run } = useBp()
  const { cn, toast } = h()
  const tone = useTone(e.from, e.to, p.data!.head)
  const [hover, setHover] = useState(false)
  const [over, setOver] = useState(false)
  const [path, lx, ly] = getBezierPath({
    sourceX: p.sourceX,
    sourceY: p.sourceY,
    targetX: p.targetX,
    targetY: p.targetY,
    sourcePosition: p.sourcePosition,
    targetPosition: p.targetPosition,
    curvature: 0.35,
  })
  const btn =
    'nodrag nopan ue:pointer-events-auto ue:flex ue:h-5 ue:w-5 ue:cursor-pointer ue:items-center ue:justify-center ue:rounded-full ue:bg-card ue:text-subtle ue:shadow-card ue:hover:text-fg'
  return (
    <>
      <BaseEdge
        id={p.id}
        path={path}
        interactionWidth={18}
        className={tone === 'run' && !run.paused ? 'edge-active' : tone === 'done' ? 'edge-trail' : undefined}
        style={{
          stroke: STROKE[tone],
          strokeWidth: tone === 'idle' ? 1.6 : tone === 'run' ? 'var(--c-flowEdge-width, 2.2px)' : 2.2,
          opacity: tone === 'idle' ? 0.8 : 1,
        }}
      />
      {/* 透明的粗线接住鼠标：移上去才出按钮，不挡画布 */}
      <path
        d={path}
        fill="none"
        stroke="transparent"
        strokeWidth={20}
        className="ue:pointer-events-auto"
        onMouseEnter={() => setHover(true)}
        onMouseLeave={() => setHover(false)}
      />
      {editable && (
        <EdgeLabelRenderer>
          <div
            className={cn(
              'ue:absolute ue:flex ue:items-center ue:gap-1 ue:transition-opacity',
              hover || over ? 'ue:opacity-100' : 'ue:opacity-0 ue:hover:opacity-100',
            )}
            style={{ transform: `translate(-50%, -50%) translate(${lx}px, ${ly}px)`, pointerEvents: 'all' }}
            onMouseEnter={() => setHover(true)}
            onMouseLeave={() => setHover(false)}
          >
            <button
              type="button"
              aria-label={t('在这里插入')}
              title={t('在这里插入（也可以把节点、脚本拖到这里）')}
              className={cn(btn, over && 'ue:scale-125 ue:bg-accent-soft ue:text-accent-text')}
              onClick={(ev) => {
                ev.stopPropagation()
                insertAt(e.at, undefined, { x: ev.clientX, y: ev.clientY })
              }}
              onDragOver={(ev) => {
                if (!canDrop(ev)) return
                ev.preventDefault()
                ev.dataTransfer.dropEffect = 'copy'
                setOver(true)
              }}
              onDragLeave={() => setOver(false)}
              onDrop={(ev) => {
                setOver(false)
                const steps = readDrop(ev)
                if (!steps) return
                ev.preventDefault()
                ev.stopPropagation()
                if (wantsCopy(ev) && steps.length === 1 && steps[0].action === 'call')
                  return void callCopy(steps[0]).then(
                    (r) => {
                      insertAt(e.at, [r.group])
                      if (r.warn) toast.error(r.warn)
                    },
                    (err: Error) => toast.error(err.message),
                  )
                insertAt(e.at, steps)
              }}
            >
              <Plus className="ue:h-3 ue:w-3" />
            </button>
            <button
              type="button"
              aria-label={t('断开')}
              title={t('断开：后面那串留在画布上，不再执行（也可以 Alt 点引脚）')}
              className={btn}
              onClick={(ev) => {
                ev.stopPropagation()
                disconnect(e.at)
              }}
            >
              <X className="ue:h-3 ue:w-3" />
            </button>
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  )
})

/** 拖线到空白处、菜单还开着时那根线：样子和拖动时的连接线一样，一直连到菜单，选完接上、取消才消失 */
const BpPendingEdge = memo(function BpPendingEdge(p: EdgeProps) {
  const [path] = getBezierPath({
    sourceX: p.sourceX,
    sourceY: p.sourceY,
    targetX: p.targetX,
    targetY: p.targetY,
    sourcePosition: p.sourcePosition,
    targetPosition: p.targetPosition,
  })
  return (
    <BaseEdge
      id={p.id}
      path={path}
      interactionWidth={0}
      style={{ stroke: 'var(--xy-connectionline-stroke, var(--accent))', strokeWidth: 1.5 }}
    />
  )
})

export const BP_EDGE_TYPES = { bp: BpEdgeView, pending: BpPendingEdge }
