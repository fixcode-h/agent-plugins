import { Plus, Square, Target, X } from 'lucide-react'
import type { GtStep } from '../../../../shared/gt-script/index.ts'
import { h, t } from '../../../host.ts'
import { TargetInput } from '../gt-cond/TargetInput.tsx'

/**
 * 比图「不比的区域」（GameTest 2.13.0 shot.match 的 ignore）：每项是控件（同「比哪里」的写法，取它这次在屏上的矩形）
 * 或一块矩形 {rect: [x, y, w, h]}（视口比例 0–1；给了「比哪里」时相对那个控件）。控件跟着界面布局走，优先用控件
 */
type Entry = Record<string, unknown>

const isRect = (e: unknown): e is { rect: unknown[] } =>
  !!e && typeof e === 'object' && Array.isArray((e as { rect?: unknown }).rect)

export function IgnoreList({ step, onChange }: { step: GtStep; onChange: (s: GtStep) => void }) {
  const { ui } = h()
  const list: unknown[] = Array.isArray(step.ignore) ? step.ignore : []
  const set = (next: unknown[]) => {
    const s = { ...step }
    if (next.length) s.ignore = next
    else delete s.ignore
    onChange(s)
  }
  const put = (i: number, v: unknown) => set(list.map((x, j) => (j === i ? v : x)))
  return (
    <div className="ue:flex ue:min-w-0 ue:flex-col ue:gap-1.5">
      {list.map((e, i) => (
        <div key={i} className="ue:flex ue:min-w-0 ue:items-start ue:gap-1">
          <div className="ue:min-w-0 ue:flex-1">
            {isRect(e) ? (
              <RectInput value={e.rect} onChange={(r) => put(i, { ...(e as Entry), rect: r })} />
            ) : (
              <TargetInput value={e} onChange={(v) => put(i, v ?? '')} />
            )}
          </div>
          <ui.IconButton
            icon={X}
            size="sm"
            label={t('去掉这一项')}
            onClick={() => set(list.filter((_, j) => j !== i))}
          />
        </div>
      ))}
      <div className="ue:flex ue:flex-wrap ue:gap-1.5">
        <ui.Button size="sm" variant="secondary" onClick={() => set([...list, ''])}>
          <Target className="ue:h-3.5 ue:w-3.5" />
          {t('加控件')}
        </ui.Button>
        <ui.Button size="sm" variant="secondary" onClick={() => set([...list, { rect: [0, 0, 0.2, 0.1] }])}>
          <Square className="ue:h-3.5 ue:w-3.5" />
          {t('加矩形')}
        </ui.Button>
        {!list.length && (
          <span className="ue:inline-flex ue:items-center ue:gap-1 ue:text-caption ue:text-subtle">
            <Plus className="ue:h-3 ue:w-3" />
            {t('没有：整块都比')}
          </span>
        )}
      </div>
    </div>
  )
}

const LABELS = ['x', 'y', 'w', 'h']

/** 矩形四个数（视口比例 0–1） */
function RectInput({ value, onChange }: { value: unknown[]; onChange: (v: number[]) => void }) {
  const { ui } = h()
  const arr = LABELS.map((_, i) => (typeof value[i] === 'number' ? (value[i] as number) : 0))
  return (
    <div className="ue:flex ue:min-w-0 ue:items-center ue:gap-1" title={t('视口比例 0–1：左上角 x、y，宽 w、高 h')}>
      {LABELS.map((l, i) => (
        <ui.Input
          key={l}
          size="sm"
          aria-label={l}
          className="ue:w-0 ue:min-w-0 ue:flex-1 ue:font-mono"
          placeholder={l}
          defaultValue={String(arr[i])}
          onChange={(e: { target: { value: string } }) => {
            const n = Number(e.target.value)
            if (!Number.isFinite(n) || n < 0 || n > 1) return
            onChange(arr.map((x, j) => (j === i ? n : x)))
          }}
        />
      ))}
    </div>
  )
}
