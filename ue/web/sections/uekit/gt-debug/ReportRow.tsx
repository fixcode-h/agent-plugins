import { ChevronRight } from 'lucide-react'
import type { GtPath, GtScript } from '../../../../shared/gt-script/index.ts'
import { h, t } from '../../../host.ts'
import { Badge } from '../../../ui.tsx'
import { StepIcon, type GtStep as ReportStep } from '../gt-run/step-parts.tsx'
import type { TreeRow } from '../gt-rows/phases.ts'
import { TREE_TEXT, treePad, TreeRules } from '../gt-rows/TreeLine.tsx'
import { autoNote, durText } from '../gt-rows/tree-view.ts'
import { recordName, stepName, titleOfKey } from './lookup.ts'
import { ReportValues } from './ReportValues.tsx'
import { StepWaitBar } from './StepTiming.tsx'
import { payloadViewsOf } from './views.ts'

/** 循环、整块重做里同一步跑了几次：合成一行后在名字后面标「执行 N 次」（用户 2026-11-30） */
export function Times({ n }: { n?: number }) {
  if (!n || n < 2) return null
  return (
    <span
      data-gt-times={n}
      className="ue:shrink-0 ue:rounded-sm ue:bg-hover ue:px-1 ue:text-caption ue:text-subtle"
      title={t('循环里跑了 {n} 次，这里是最后一次的结果', { n })}
    >
      {t('执行 {n} 次', { n })}
    </span>
  )
}

/** onFail: retry 重做过的步骤（GameTest 2.21.0）：前面失败的那几次不列，不标出来就看不出这一步偶尔会失败 */
function Redone({ n }: { n?: number }) {
  if (!n) return null
  return (
    <span
      data-gt-retried={n}
      className="ue:shrink-0 ue:rounded-sm ue:bg-warning/12 ue:px-1 ue:text-caption ue:text-warning"
      title={t('前 {n} 次没通过，按「失败了：重试」又做了一遍；这里是最后一次的结果', { n })}
    >
      {t('重试过 {n} 次', { n })}
    </span>
  )
}

/** 一行的名字：脚本里能对上节点的用节点标题，否则用记录里的 title / note / 动作名；块、调用还没记录时用路径 */
export function reportRowName(row: TreeRow<ReportStep>, doc?: GtScript) {
  const s = row.step
  if (!s)
    return row.kind === 'block'
      ? titleOfKey(doc, row.key).title || t('步骤 {name}', { name: row.key })
      : t('调用 {name}', { name: stepName(doc, { key: row.key }).title })
  // 和运行记录同一份命名（lookup.ts 的 stepName）：子脚本里的不对到这份脚本上，对不上的按记录里的字段生成「点击 …」
  return recordName(doc, s)
}

/**
 * 报告的一行（用户 2026-11-30 效果图）：每层缩进 20px，上级块画竖线连着，和上一行之间一条细线；
 * 块、调用能折叠，名字后写「N 步」；失败的整行淡红底、左边红线，原因和当时的变量紧跟在下面；
 * 10ms 以下不写用时，1s 以上用正文色。点名字选中脚本里那个节点（GameTest 页）
 */
export function ReportRow({
  row,
  id,
  doc,
  project,
  onSelect,
  aborted,
  rule,
  kids,
  collapsed,
  onToggle,
  flash,
  failedHere,
}: {
  row: TreeRow<ReportStep>
  /** 定位用：data-gt-row 的值 */
  id: string
  doc?: GtScript
  project: string
  onSelect: (p: GtPath) => void
  /** 这次游戏被停：失败的那步是被打断的，按警告画 */
  aborted?: boolean
  /** 和上一行之间画分隔线（每段第一行不画：段标题已经有线） */
  rule: boolean
  /** 直接子行数：大于 0 才能折叠 */
  kids: number
  collapsed: boolean
  onToggle: () => void
  /** 刚被「定位」过来：闪一下 */
  flash?: boolean
  /** 失败就失败在这一步（块失败是因为里面某一步失败时，块那行不整行标红，只标那一步） */
  failedHere?: boolean
}) {
  const { cn } = h()
  const s = row.step
  const pad = treePad(row.depth)
  const path = s && !s.calls?.length ? titleOfKey(doc, String(s.id ?? s.path ?? '')).path : undefined
  const soft = !!s && (s.warn || (aborted && s.status === 'failed'))
  const bad = !!s && s.status === 'failed' && !soft
  const note = s?.auto ? autoNote(s.message) : s?.status === 'skipped' ? s.message || t('没跑') : ''
  return (
    <li
      data-gt-row={id}
      className={cn('ue:relative ue:transition-colors', flash && 'ue:bg-accent-soft')}
      style={bad && failedHere && !flash ? { background: BAD_BG, boxShadow: 'inset 2px 0 0 var(--danger)' } : undefined}
    >
      <TreeRules depth={row.depth} rule={rule} />
      <div className="ue:flex ue:min-h-7 ue:items-center ue:gap-2 ue:py-1 ue:pr-3" style={{ paddingLeft: pad }}>
        {kids > 0 ? (
          <button
            type="button"
            aria-expanded={!collapsed}
            onClick={onToggle}
            className="ue:grid ue:h-3.5 ue:w-3.5 ue:shrink-0 ue:place-items-center ue:text-subtle ue:hover:text-fg"
          >
            <ChevronRight className={cn('ue:h-3.5 ue:w-3.5', !collapsed && 'ue:rotate-90')} />
          </button>
        ) : (
          <span className="ue:w-3.5 ue:shrink-0" />
        )}
        <button
          type="button"
          disabled={!path}
          onClick={() => path && onSelect(path)}
          className={cn(
            'ue:flex ue:min-w-0 ue:flex-1 ue:items-center ue:gap-2 ue:text-left',
            path && 'ue:cursor-pointer',
          )}
        >
          <span className="ue:shrink-0">
            <StepIcon s={!s ? undefined : soft ? 'warned' : s.status} />
          </span>
          <span
            className={cn('ue:min-w-0 ue:truncate ue:text-footnote', s ? 'ue:text-fg' : 'ue:text-muted')}
            title={String(s?.id ?? s?.path ?? row.key)}
          >
            {reportRowName(row, doc)}
          </span>
          {kids > 0 && <span className="ue:shrink-0 ue:text-caption ue:text-subtle">{t('{n} 步', { n: kids })}</span>}
          <Times n={row.times} />
          <Redone n={s?.retried} />
          {s?.auto && (
            <span className="ue:inline-flex ue:shrink-0">
              <Badge tone="muted" title={t('GameTest 自己加的步骤，脚本里没有')}>
                {t('自动')}
              </Badge>
            </span>
          )}
          {note && <span className="ue:min-w-0 ue:truncate ue:text-caption ue:text-subtle">{note}</span>}
        </button>
        <span
          className={cn(
            'ue:shrink-0 ue:font-mono ue:text-caption',
            (s?.durationMs ?? 0) >= 1000 ? 'ue:text-fg' : 'ue:text-subtle',
          )}
        >
          <StepWaitBar timing={s?.timing} durationMs={s?.durationMs} />
          {durText(s?.durationMs)}
          {!!s?.pausedMs && (
            <span
              className="ue:ml-1.5 ue:text-run"
              title={t('这一步中途被打断了 {d}（断点、长加载或对话框），这段时间不算用时和超时', {
                d: durText(s.pausedMs),
              })}
            >
              {t('停了 {d}', { d: durText(s.pausedMs) })}
            </span>
          )}
        </span>
      </div>
      {s?.status === 'failed' && s.message && (
        <p
          className={cn('ue:pr-3 ue:pb-1 ue:text-caption ue:break-words', soft ? 'ue:text-warning' : 'ue:text-danger')}
          style={{ paddingLeft: pad + TREE_TEXT }}
        >
          {s.message}
        </p>
      )}
      {s && <ReportValues project={project} payload={s.payload} indent={pad + TREE_TEXT} />}
      {s &&
        payloadViewsOf(s.payload).map(({ key, View }) => (
          <div key={key} className="ue:pr-3 ue:pb-1.5" style={{ paddingLeft: pad + TREE_TEXT }}>
            <View project={project} payload={s.payload ?? {}} at={path} ok={s.status === 'succeeded'} compact />
          </div>
        ))}
    </li>
  )
}

const BAD_BG = 'color-mix(in oklab, var(--danger) 8%, transparent)'
