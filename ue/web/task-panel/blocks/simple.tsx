import { ExternalLink, FileSearch, FlaskConical, ListChecks, MousePointerClick, Star } from 'lucide-react'
import { useUe } from '../../ctx.tsx'
import { runSub } from '../../gt-tool-card/link.ts'
import { h, t } from '../../host.ts'
import { FavList } from '../../sections/overview/Favorites.tsx'
import { AttentionRow } from '../../sections/overview/parts.tsx'
import { Readouts } from '../../sections/overview/Readouts.tsx'
import { SelectionList } from '../../selection/SelectionCard.tsx'
import { useEditorSelection } from '../../selection/use-selection.ts'
import { Badge, fmtTime } from '../../ui.tsx'
import { useTaskData } from '../ctx.tsx'
import { BarAction, FoldCard } from '../FoldCard.tsx'
import type { BlockProps } from '../blocks.ts'

/** 读数：概览同一套，换掉进程数（实例卡上已有）、加最近一次测试；不折叠 */
export function ReadoutsBlock() {
  const { badges, go } = useUe()
  const { data: d } = useTaskData()
  return (
    <Readouts
      compact
      show={['frame', 'logs', 'dirty', 'tests']}
      live={d.live}
      badges={badges}
      lastRun={d.lastRun}
      go={go}
    />
  )
}

/** 需要你处理：和概览同一份条目（attentionItems），没有要处理的事时整块不占地方 */
export function AttentionBlock({ open, onToggle }: BlockProps) {
  const { data: d } = useTaskData()
  if (!d.items.length) return null
  return (
    <FoldCard
      icon={ListChecks}
      title={t('需要你处理')}
      count={d.items.length}
      summary={d.items[0].title}
      open={open}
      onToggle={onToggle}
    >
      <ul className="ue:flex ue:flex-col ue:divide-y ue:divide-line">
        {d.items.map((it) => (
          <AttentionRow key={it.key} item={it} disabled={!!d.busy} />
        ))}
      </ul>
    </FoldCard>
  )
}

/** 编辑器里选中：概览的选中列表，每行多一个「带进对话」；编辑器没开时整块不占地方 */
export function SelectionBlock({ open, onToggle }: BlockProps) {
  const sel = useEditorSelection()
  const { send } = useTaskData()
  if (!sel.inst) return null
  const d = sel.data
  const first = d?.actors[0] ?? d?.assets[0]
  const n = (d?.actorCount ?? 0) + (d?.assets.length ?? 0)
  return (
    <FoldCard
      icon={MousePointerClick}
      title={t('编辑器里选中')}
      count={n || undefined}
      summary={first ? String(('label' in first && first.label) || first.name) : t('没选中东西')}
      open={open}
      onToggle={onToggle}
    >
      <SelectionList sel={sel} onSend={send} />
    </FoldCard>
  )
}

/** 常用：GM 页「常用」里的宏和 GM，一键执行（截视口在「视口」块里） */
export function FavoritesBlock({ open, onToggle }: BlockProps) {
  const { go } = useUe()
  return (
    <FoldCard
      icon={Star}
      title={t('常用')}
      summary={t('GM 页里点了星标的宏和 GM')}
      open={open}
      onToggle={onToggle}
      actions={<BarAction icon={ExternalLink} label={t('GM 页')} onClick={() => go('gm')} />}
    >
      <FavList className="ue:gap-1.5 ue:p-3" />
    </FoldCard>
  )
}

/** 测试运行：这个项目最近的 GameTest 运行（不限这个对话），点了在测试页打开报告 */
export function TestsBlock({ open, onToggle }: BlockProps) {
  const { go } = useUe()
  const { cn } = h()
  const { data: d } = useTaskData()
  const last = d.lastRun
  return (
    <FoldCard
      icon={FlaskConical}
      title={t('测试运行')}
      summary={
        last
          ? `${last.name} ${last.succeeded ? t('全部通过') : t('{f}/{n} 失败', { f: last.failed, n: last.total })}`
          : t('还没跑过')
      }
      open={open}
      onToggle={onToggle}
      actions={<BarAction icon={ExternalLink} label={t('测试页')} onClick={() => go('gametest')} />}
    >
      {!d.runs.length ? (
        <p className="ue:px-3 ue:py-3 ue:text-footnote ue:text-subtle">{t('这个项目还没有 GameTest 运行记录')}</p>
      ) : (
        <ul className="ue:flex ue:flex-col ue:divide-y ue:divide-line">
          {d.runs.slice(0, 6).map((r) => (
            <li key={r.runId}>
              <button
                type="button"
                disabled={!r.scenario}
                onClick={() => r.scenario && go('gametest', runSub(r.scenario, r.runId))}
                className="ue:flex ue:w-full ue:cursor-pointer ue:items-center ue:gap-2 ue:px-3 ue:py-2 ue:text-left ue:hover:bg-hover ue:disabled:cursor-default"
              >
                <Badge tone={r.succeeded ? 'ok' : 'danger'}>
                  {r.succeeded ? t('通过') : t('{f} 失败', { f: r.failed })}
                </Badge>
                <span className="ue:min-w-0 ue:flex-1 ue:truncate ue:text-body ue:text-fg">{r.name}</span>
                <span className={cn('ue:shrink-0 ue:text-caption ue:text-subtle')}>
                  {r.startedAtUtc ? fmtTime(r.startedAtUtc) : ''}
                </span>
                {r.scenario && <FileSearch className="ue:h-3.5 ue:w-3.5 ue:shrink-0 ue:text-subtle" />}
              </button>
            </li>
          ))}
        </ul>
      )}
    </FoldCard>
  )
}
