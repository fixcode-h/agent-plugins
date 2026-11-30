import { useEffect, useState } from 'react'
import { useReactFlow } from '@xyflow/react'
import { LocateFixed } from 'lucide-react'
import { local } from '@panel/web/src/lib/prefs/index'
import { h, t } from '../../../../host.ts'

/**
 * 跟随模式（用户 2026-11-30，默认开）：运行时视口一直对着正在执行的节点，跑进子图时画布跟着进去（FlowEditView 换层）。
 * 开关记在本机（`ue.gt.` 前缀，设置 → 外观 →「界面状态」里能重置）
 */
const FOLLOW_KEY = 'ue.gt.flow.follow'

export function useFollowPref(): [boolean, (v: boolean) => void] {
  const [on, setOn] = useState(() => local.get(FOLLOW_KEY) !== '0')
  return [
    on,
    (v) => {
      setOn(v)
      local.set(FOLLOW_KEY, v ? '1' : '0')
    },
  ]
}

/** 工具条上的「跟随」开关 */
export function FollowToggle({ on, onChange, live }: { on: boolean; onChange: (v: boolean) => void; live: boolean }) {
  const { ui, cn } = h()
  return (
    <ui.IconButton
      icon={LocateFixed}
      size="sm"
      label={
        on
          ? t('跟随：开（运行时视口跟着正在执行的节点，点一下关掉）')
          : t('跟随：关（点一下打开，运行时视口跟着正在执行的节点）')
      }
      aria-pressed={on}
      className={cn(on && 'ue:bg-sel ue:text-fg', on && live && 'ue:text-run')}
      onClick={() => onChange(!on)}
    />
  )
}

/**
 * 把视口挪到 target 节点中间（保持当前缩放，平滑移过去）。要在 ReactFlow 里面渲染。
 * tick 变了也重新对一次（换了一层、同一步又跑了一轮）；节点刚换层时还没量出尺寸，等几帧再对
 */
export function FollowCamera({ target, tick }: { target?: string; tick?: string }) {
  const rf = useReactFlow()
  useEffect(() => {
    if (!target) return
    let tries = 0
    let id = 0
    const go = () => {
      const n = rf.getInternalNode(target)
      const w = n?.measured?.width
      const hgt = n?.measured?.height
      if (!n || !w || !hgt) {
        if (++tries < 30) id = requestAnimationFrame(go)
        return
      }
      const p = n.internals.positionAbsolute
      void rf.setCenter(p.x + w / 2, p.y + hgt / 2, { zoom: rf.getZoom(), duration: 300 })
    }
    id = requestAnimationFrame(go)
    return () => cancelAnimationFrame(id)
  }, [target, tick, rf])
  return null
}
