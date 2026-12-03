import { useEffect, useRef, useState, type CSSProperties, type PointerEvent, type RefObject } from 'react'

/**
 * 贴图大预览的滚轮缩放和拖动（用户 2026-12-03 要求）：滚轮以鼠标位置为中心缩放，放大后按住拖动看别处，双击在适应窗口和放大之间切换。
 * 手势和面板 ZoomImage（看附件大图用的）一致；那个组件只画一张 img，这里图上还盖着标注层，
 * 标注层按图片的实际显示宽度算坐标，所以放大改的是图片宽度（标注层跟着变大、坐标照样对），不用 transform: scale
 */
const MIN = 1
const MAX = 10
const DOUBLE = 2.5

export interface PreviewZoom {
  s: number
  x: number
  y: number
}
const FIT: PreviewZoom = { s: 1, x: 0, y: 0 }

/** 以容器里的点 (px, py)（相对容器中心）为中心缩放到 s：这个点下面的画面位置不动 */
export function zoomAround(v: PreviewZoom, s: number, px: number, py: number): PreviewZoom {
  const next = Math.min(MAX, Math.max(MIN, s))
  if (next === MIN) return FIT
  const k = next / v.s
  return { s: next, x: px - (px - v.x) * k, y: py - (py - v.y) * k }
}

export function usePreviewZoom(
  box: RefObject<HTMLElement | null>,
  img: RefObject<HTMLImageElement | null>,
  key: string,
  enabled: boolean,
) {
  const [v, setV] = useState<PreviewZoom>(FIT)
  // 适应窗口时图片的宽度：放大按它乘倍数
  const base = useRef(0)
  const drag = useRef<{ x: number; y: number; vx: number; vy: number } | null>(null)
  useEffect(() => setV(FIT), [key])
  const at = (cx: number, cy: number) => {
    const r = box.current!.getBoundingClientRect()
    return [cx - r.left - r.width / 2, cy - r.top - r.height / 2] as const
  }
  const measure = () => {
    if (img.current && view.current.s === 1) base.current = img.current.clientWidth
  }
  const view = useRef(v)
  view.current = v
  // 滚轮要能 preventDefault（不让外面跟着滚），React 的 onWheel 是被动监听，只能自己挂
  useEffect(() => {
    const el = box.current
    if (!el) return
    const on = (e: WheelEvent) => {
      e.preventDefault()
      measure()
      const [px, py] = at(e.clientX, e.clientY)
      setV((cur) => zoomAround(cur, cur.s * Math.exp(-e.deltaY * 0.0015), px, py))
    }
    el.addEventListener('wheel', on, { passive: false })
    return () => el.removeEventListener('wheel', on)
    // 挂一次就行：里面只读 ref
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const zoomed = v.s > 1
  return {
    zoom: v.s,
    reset: () => setV(FIT),
    /** 盖在图片外面那层（图片 + 标注层）的位置 */
    // 放大后比容器还大，grid 居中不再管用：改成绝对定位在容器中心，再按平移量挪
    wrapStyle: (zoomed
      ? {
          position: 'absolute',
          left: '50%',
          top: '50%',
          transform: `translate(calc(-50% + ${v.x}px), calc(-50% + ${v.y}px))`,
        }
      : {}) as CSSProperties,
    /** 图片本身：放大时去掉适应窗口的限制，宽度按倍数算 */
    imgStyle: (zoomed && base.current
      ? { width: base.current * v.s, maxWidth: 'none', maxHeight: 'none', cursor: drag.current ? 'grabbing' : 'grab' }
      : {}) as CSSProperties,
    /** 放大后按住图片拖动；标注工具在用时不拖（标注层接管了指针） */
    imgHandlers: {
      onPointerDown: (e: PointerEvent<HTMLImageElement>) => {
        if (!enabled || !zoomed || e.button !== 0) return
        drag.current = { x: e.clientX, y: e.clientY, vx: v.x, vy: v.y }
        e.currentTarget.setPointerCapture(e.pointerId)
      },
      onPointerMove: (e: PointerEvent<HTMLImageElement>) => {
        const d = drag.current
        if (d) setV((cur) => ({ ...cur, x: d.vx + e.clientX - d.x, y: d.vy + e.clientY - d.y }))
      },
      onPointerUp: () => {
        drag.current = null
      },
      onDoubleClick: (e: { clientX: number; clientY: number }) => {
        if (!enabled) return
        measure()
        const [px, py] = at(e.clientX, e.clientY)
        setV((cur) => (cur.s > 1 ? FIT : zoomAround(cur, DOUBLE, px, py)))
      },
    },
  }
}
