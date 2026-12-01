import { ChevronDown, ChevronRight, Radio } from 'lucide-react'
import { useState } from 'react'
import { ppost, useLoad } from '../../../api.ts'
import { h, t } from '../../../host.ts'
import type { GtEventTape } from '../gt-run/types.ts'

/**
 * 报告里的「事件录像带」（GameTest 2.15.0）：每卷一行「录像带 clink · 37 条」，点开读 events/<名字>.jsonl，
 * 按时间列出每条事件（序号、时间、名字、在哪一步、数据）。等事件没等到时先看这里：要等的那条到底来没来、什么时候来的
 */
interface TapeRecord {
  n?: number
  name?: string
  atMs?: number
  step?: string
  data?: unknown
}

/** 一卷最多列多少条：再多的看文件（jsonl 本身也只读开头 256 KB） */
const MAX_ROWS = 300

const clock = (atMs?: number) => (atMs === undefined ? '' : `${(atMs / 1000).toFixed(2)}s`)

function parseTape(text: string): TapeRecord[] {
  const out: TapeRecord[] = []
  for (const line of text.split('\n')) {
    const s = line.trim()
    if (!s) continue
    try {
      out.push(JSON.parse(s) as TapeRecord)
    } catch {
      // 读到截断处的半行：前面的照常列
    }
  }
  return out
}

function dataText(d: unknown) {
  if (d === undefined) return ''
  const s = typeof d === 'string' ? d : JSON.stringify(d)
  return s.length > 200 ? `${s.slice(0, 200)}…` : s
}

function TapeRows({ project, file, stepName }: { project: string; file: string; stepName?: (path: string) => string }) {
  const r = useLoad(
    () => ppost<{ text: string; truncated?: boolean }>(project, 'ext/gt/text', { file }),
    [project, file],
  )
  if (r.error) return <p className="ue:text-caption ue:text-subtle">{t('录像带文件读不了：{e}', { e: r.error })}</p>
  if (!r.data) return <p className="ue:text-caption ue:text-subtle">{t('读取中…')}</p>
  const all = parseTape(r.data.text)
  const rows = all.slice(0, MAX_ROWS)
  return (
    <div className="ue:flex ue:flex-col ue:gap-0.5">
      <ol className="ue:ml-1.5 ue:flex ue:flex-col ue:gap-0.5 ue:border-l ue:border-line ue:pl-3">
        {rows.map((e, i) => (
          <li key={i} className="ue:flex ue:min-w-0 ue:items-baseline ue:gap-2" data-gt-event={e.n}>
            <span className="ue:w-8 ue:shrink-0 ue:font-mono ue:text-subtle">#{e.n ?? '?'}</span>
            <span className="ue:w-14 ue:shrink-0 ue:font-mono ue:text-subtle">{clock(e.atMs)}</span>
            <span className="ue:shrink-0 ue:font-mono ue:text-fg">{e.name}</span>
            <span className="ue:min-w-0 ue:truncate ue:font-mono ue:text-muted" title={dataText(e.data)}>
              {dataText(e.data)}
            </span>
            {e.step && (
              <span className="ue:ml-auto ue:shrink-0 ue:truncate ue:text-subtle" title={e.step}>
                {stepName?.(e.step) ?? e.step}
              </span>
            )}
          </li>
        ))}
      </ol>
      {(all.length > MAX_ROWS || r.data.truncated) && (
        <p className="ue:text-caption ue:text-subtle">{t('只列了前面的，完整的在 {f}', { f: file })}</p>
      )}
    </div>
  )
}

function Tape({
  project,
  name,
  tape,
  stepName,
}: {
  project: string
  name: string
  tape: GtEventTape
  stepName?: (path: string) => string
}) {
  const { cn } = h()
  const [open, setOpen] = useState(false)
  const Chev = open ? ChevronDown : ChevronRight
  return (
    <div className="ue:min-w-0 ue:text-caption" data-gt-tape={name}>
      <button
        type="button"
        aria-expanded={open}
        disabled={!tape.file}
        onClick={() => setOpen((v) => !v)}
        className={cn(
          'ue:flex ue:max-w-full ue:items-center ue:gap-1 ue:whitespace-nowrap ue:text-subtle',
          tape.file && 'ue:hover:text-fg',
        )}
      >
        <Chev className="ue:h-3 ue:w-3 ue:shrink-0" />
        <Radio className="ue:h-3 ue:w-3 ue:shrink-0" />
        <span className="ue:shrink-0">{t('录像带「{n}」{c} 条', { n: name, c: tape.count ?? 0 })}</span>
        {!!tape.dropped && (
          <span className="ue:truncate ue:text-warning">{t('（最早的 {d} 条被挤掉了）', { d: tape.dropped })}</span>
        )}
        {tape.contract && <span className="ue:truncate">{t('· 契约 {c}', { c: tape.contract })}</span>}
      </button>
      {open && tape.file && (
        <div className="ue:mt-1">
          <TapeRows project={project} file={tape.file} stepName={stepName} />
        </div>
      )}
    </div>
  )
}

export function EventTapes({
  project,
  tapes,
  stepName,
}: {
  project: string
  tapes: Record<string, GtEventTape>
  stepName?: (path: string) => string
}) {
  const names = Object.keys(tapes)
  if (!names.length) return null
  return (
    <div className="ue:flex ue:flex-col ue:gap-1 ue:px-3.5 ue:pb-2">
      {names.map((n) => (
        <Tape key={n} project={project} name={n} tape={tapes[n]} stepName={stepName} />
      ))}
    </div>
  )
}
