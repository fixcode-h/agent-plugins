import { Film, Loader2, Pause, Play } from 'lucide-react'
import { useEffect, useState } from 'react'
import { ppost } from '../../../api.ts'
import { h, t } from '../../../host.ts'
import { ErrorText } from '../../../ui.tsx'

/** GameTest 2.13.0 失败前回放的 frames.json */
interface ReplayFrame {
  file: string
  /** 离失败还有几秒（负数） */
  t?: number
  step?: string
  click?: [number, number]
  clickKind?: string
  boxMin?: [number, number]
  boxMax?: [number, number]
  boxState?: string
}
interface ReplayData {
  width?: number
  height?: number
  fps?: number
  frames: ReplayFrame[]
}

export interface ReplayInfo {
  dir: string
  frames?: number
  seconds?: number
}

export const replayOf = (payload?: Record<string, unknown>): ReplayInfo | undefined => {
  const r = payload?.replay as ReplayInfo | undefined
  return r && typeof r.dir === 'string' ? r : undefined
}

const BOX_COLOR: Record<string, string> = {
  running: 'ue:border-warning',
  ok: 'ue:border-success',
  failed: 'ue:border-danger',
}

/**
 * 失败前回放（全面审视 M5）：失败那一步之前最近几秒的画面（GameTest 跑着时每秒截 2 帧小图存内存，失败才写盘），
 * 逐帧看、能播放，画面上标出那一帧在做哪一步、点在哪、框的控件。点开才读，不点不占流量
 */
export function Replay({ project, info }: { project: string; info: ReplayInfo }) {
  const { api, cn, ui } = h()
  const [data, setData] = useState<ReplayData>()
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [at, setAt] = useState(0)
  const [playing, setPlaying] = useState(false)
  const frames = data?.frames ?? []
  useEffect(() => {
    if (!playing || !frames.length) return
    const tm = setInterval(
      () => setAt((i) => (i + 1 < frames.length ? i + 1 : (setPlaying(false), i))),
      1000 / Math.max(1, data?.fps ?? 2),
    )
    return () => clearInterval(tm)
  }, [playing, frames.length, data?.fps])
  const open = () => {
    setLoading(true)
    setError('')
    ppost<{ text: string; truncated?: boolean }>(project, 'ext/gt/text', { file: `${info.dir}/frames.json` })
      .then((r) => {
        const d = JSON.parse(r.text) as ReplayData
        setData(d)
        setAt(Math.max(0, (d.frames?.length ?? 1) - 1))
      })
      .catch((e: Error) => setError(e.message))
      .finally(() => setLoading(false))
  }
  if (!data)
    return (
      <div className="ue:flex ue:items-center ue:gap-2">
        <ui.Button size="sm" variant="ghost" onClick={open} disabled={loading}>
          {loading ? <Loader2 className="ue:h-3.5 ue:w-3.5 ue:animate-spin" /> : <Film className="ue:h-3.5 ue:w-3.5" />}
          {t('失败前回放（{s} 秒，{n} 帧）', { s: info.seconds ?? '?', n: info.frames ?? '?' })}
        </ui.Button>
        {error && <ErrorText>{error}</ErrorText>}
      </div>
    )
  const f = frames[at]
  if (!f) return <p className="ue:text-caption ue:text-subtle">{t('回放里没有画面')}</p>
  const url = api.url(`/p/${encodeURIComponent(project)}/ext/file?path=${encodeURIComponent(`${info.dir}/${f.file}`)}`)
  const pct = (v: number) => `${(v * 100).toFixed(2)}%`
  return (
    <div data-gt-replay={frames.length} className="ue:flex ue:flex-col ue:gap-1.5">
      <div className="ue:relative ue:overflow-hidden ue:rounded-lg ue:border ue:border-line ue:bg-black">
        <img src={url} alt={t('失败前回放')} className="ue:block ue:w-full" />
        {f.boxMin && f.boxMax && (
          <div
            className={cn(
              'ue:pointer-events-none ue:absolute ue:border-2',
              BOX_COLOR[f.boxState ?? ''] ?? 'ue:border-accent',
            )}
            style={{
              left: pct(f.boxMin[0]),
              top: pct(f.boxMin[1]),
              width: pct(f.boxMax[0] - f.boxMin[0]),
              height: pct(f.boxMax[1] - f.boxMin[1]),
            }}
          />
        )}
        {f.click && (
          <div
            className="ue:pointer-events-none ue:absolute ue:h-3 ue:w-3 ue:-translate-x-1/2 ue:-translate-y-1/2 ue:rounded-full ue:border-2 ue:border-accent"
            style={{ left: pct(f.click[0]), top: pct(f.click[1]) }}
          />
        )}
      </div>
      <div className="ue:flex ue:items-center ue:gap-2">
        <ui.IconButton
          icon={playing ? Pause : Play}
          size="sm"
          label={playing ? t('暂停') : t('播放')}
          onClick={() => {
            if (!playing && at >= frames.length - 1) setAt(0)
            setPlaying(!playing)
          }}
        />
        <input
          type="range"
          aria-label={t('第几帧')}
          min={0}
          max={frames.length - 1}
          value={at}
          onChange={(e) => {
            setPlaying(false)
            setAt(Number(e.target.value))
          }}
          className="ue:min-w-0 ue:flex-1 ue:accent-accent"
        />
        <span className="ue:shrink-0 ue:font-mono ue:text-caption ue:text-subtle">
          {f.t !== undefined ? t('失败前 {s} 秒', { s: Math.abs(f.t).toFixed(1) }) : `${at + 1}/${frames.length}`}
        </span>
      </div>
      {f.step && <span className="ue:text-caption ue:text-muted">{t('在做：{s}', { s: f.step })}</span>}
    </div>
  )
}
