import { ExternalLink, MessageSquarePlus, ScrollText } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { SplitHandle, usePaneHeight } from '@panel/web/src/components/ui/split-pane'
import { local } from '@panel/web/src/lib/prefs/index'
import { ppost, useLoad } from '../../api.ts'
import { useUe } from '../../ctx.tsx'
import { h, t } from '../../host.ts'
import { logTone } from '../../log-view/LogEntryRow.tsx'
import { useLogPush } from '../../log-view/log-push.ts'
import { clock, collapse, lineText, type Line } from '../../sections/LogParts.tsx'
import { ErrorText } from '../../ui.tsx'
import { useTaskData } from '../ctx.tsx'
import { BarAction, FoldCard } from '../FoldCard.tsx'
import type { BlockProps } from '../blocks.ts'

const LEVEL_KEY = 'ue:task-panel:log-level'
/** 取最新多少条：右栏只看最近的，看全去日志页 */
const LIMIT = 40
/** 推送来得密（刷屏）时最多隔这么久取一次 */
const THROTTLE_MS = 1500

type Level = 'Error' | 'Warning' | 'all'

/**
 * 最近日志：错误 / 警告 / 全部，只列最新几十条，新的在下（和日志页一样）。数据是日志页同一个接口（POST logs，
 * 在跑时问桥接要最新的 N 条，没在跑时读日志文件），有新写入时按日志页同一套推送重取，不定时轮询。
 * 高度能拖、记在本机（面板 split-pane）
 */
export function LogsBlock({ open, onToggle }: BlockProps) {
  const { project, badges, go } = useUe()
  const { send } = useTaskData()
  const { ui, cn } = h()
  const [level, setLevel] = useState<Level>(() => {
    const v = local.get(LEVEL_KEY)
    return v === 'Warning' || v === 'all' ? v : 'Error'
  })
  const res = useLoad(
    () =>
      open
        ? ppost<{ lines: Line[] }>(project.id, 'logs', {
            verbosity: level === 'all' ? '' : level,
            exact: true,
            limit: LIMIT,
          }).then((r) => r.lines ?? [])
        : Promise.resolve(undefined),
    [project.id, level, open],
  )
  // 推送节流：刷屏时一秒几十次，取完一次至少隔 THROTTLE_MS 再取
  const last = useRef(0)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useLogPush(project.id, () => {
    if (!open || timer.current) return
    const wait = Math.max(0, last.current + THROTTLE_MS - Date.now())
    timer.current = setTimeout(() => {
      timer.current = undefined
      last.current = Date.now()
      void res.reload()
    }, wait)
  })
  useEffect(() => () => clearTimeout(timer.current), [])
  const pane = usePaneHeight('ue-task-logs', '12rem', 80)
  const boxRef = useRef<HTMLDivElement>(null)
  const rows = collapse(res.data ?? [])
  // 新的在下：内容变了滚到底
  useEffect(() => {
    const b = boxRef.current
    if (b) b.scrollTop = b.scrollHeight
  }, [res.data])
  const pick = (v: Level) => {
    setLevel(v)
    local.set(LEVEL_KEY, v)
  }
  const errors = badges?.errors
  return (
    <FoldCard
      icon={ScrollText}
      title={t('最近日志')}
      count={errors !== undefined ? t('{e} 错误 · {w} 警告', { e: errors, w: badges?.warnings ?? 0 }) : undefined}
      open={open}
      onToggle={onToggle}
      actions={
        <BarAction
          icon={ExternalLink}
          label={t('日志页')}
          onClick={() => go('logs', level === 'Error' ? 'error' : '')}
        />
      }
    >
      <div className="ue:flex ue:items-center ue:gap-2 ue:border-b ue:border-line ue:px-3 ue:py-1.5">
        <ui.Segmented
          size="sm"
          value={level}
          onChange={(v: Level) => pick(v)}
          options={[
            { id: 'Error' as const, label: t('错误') },
            { id: 'Warning' as const, label: t('警告') },
            { id: 'all' as const, label: t('全部') },
          ]}
        />
        {send && rows.length > 0 && (
          <BarAction
            icon={MessageSquarePlus}
            label={t('带进对话')}
            title={t('把这里列出的日志放进对话输入框')}
            onClick={() =>
              send(
                rows.map((l) => `${clock(l.at ?? l.rx)} ${lineText(l)}${l.count > 1 ? ` ×${l.count}` : ''}`).join('\n'),
              )
            }
          />
        )}
      </div>
      <div
        ref={boxRef}
        style={{ height: pane.size }}
        className="ue:overflow-auto ue:bg-term-bg ue:py-1 ue:font-mono ue:text-footnote ue:leading-5"
      >
        <div className="ue:px-3">
          <ErrorText>{res.error}</ErrorText>
        </div>
        {res.data && !rows.length && (
          <p className="ue:px-3 ue:py-2 ue:text-term-subtle">
            {level === 'Error' ? t('没有错误') : level === 'Warning' ? t('没有警告') : t('还没有日志')}
          </p>
        )}
        {rows.map((l) => (
          <div key={l.seq} className={cn('ue:flex ue:gap-2 ue:px-3', logTone(l.verbosity))} title={l.text}>
            <span className="ue:w-15 ue:shrink-0 ue:text-term-subtle">{clock(l.at ?? l.rx)}</span>
            <span className="ue:max-w-32 ue:shrink-0 ue:truncate ue:text-term-subtle">{l.category}</span>
            <span className="ue:min-w-0 ue:flex-1 ue:truncate ue:whitespace-pre">{l.text.split('\n')[0]}</span>
            {l.count > 1 && <span className="ue:shrink-0 ue:text-term-subtle">×{l.count}</span>}
          </div>
        ))}
      </div>
      {/* 拖动条在框下沿：往下拖变高；上限不按外框算（右栏整列滚动，没有固定高度） */}
      <SplitHandle pane={pane} paneRef={boxRef} reserve={() => -100000} />
    </FoldCard>
  )
}
