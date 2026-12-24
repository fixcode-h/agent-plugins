import { FileSearch, History, Undo2 } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { HistoryItem } from '../../../server/types.ts'
import { ppost, useAction } from '../../api.ts'
import { useUe } from '../../ctx.tsx'
import { runSub } from '../../gt-tool-card/link.ts'
import { h, t } from '../../host.ts'
import { Badge, Confirm, fmtTime, type Tone } from '../../ui.tsx'
import { useTaskData } from '../ctx.tsx'
import { BarAction, FoldCard } from '../FoldCard.tsx'
import type { BlockProps } from '../blocks.ts'

/** 最多列几条：更早的去操作记录页看 */
const SHOW = 20

/** 操作记录的一条归到哪一类（标签和颜色）：按操作名，不看摘要文字 */
export function tagOf(op: string): { label: string; tone: Tone } {
  if (op.startsWith('gt.')) return { label: t('测试'), tone: 'run' }
  if (op === 'gm.run' || op === 'lua.gm') return { label: 'GM', tone: 'muted' }
  if (op === 'console' || op === 'cvar.set') return { label: t('命令'), tone: 'muted' }
  if (op === 'lua.exec' || op === 'lua.call' || op === 'lua.reload') return { label: 'Lua', tone: 'muted' }
  if (op === 'pie' || op === 'editor.map' || op === 'livecoding') return { label: t('编辑器'), tone: 'muted' }
  if (op === 'python' || op === 'editor.call') return { label: 'Python', tone: 'muted' }
  return { label: t('修改'), tone: 'accent' }
}

/**
 * 「这个对话」：这个对话里 Agent 通过 UE 工具做过的事（操作记录里 actor 是这个对话的），新的在上：
 * 修改能撤回、跑的 GameTest 带结果和报告入口、GM 和命令照原样列。数据是概览同一份操作记录，不另取
 */
export function ConversationBlock({ open, onToggle }: BlockProps) {
  const { go, project } = useUe()
  const { toast } = h()
  const { taskId, data: d } = useTaskData()
  const { busy, run } = useAction()
  const [confirm, setConfirm] = useState(false)
  const mine = (d.hist.data?.items ?? [])
    .filter((i) => i.actor.kind === 'agent' && i.actor.taskId === taskId)
    // 新的在上（接口给的顺序不保证）
    .sort((a, b) => b.at.localeCompare(a.at))
  // 「全部撤回」只管运行时修改：改好、存好的资源不能跟着一起撤掉，它们在行里单独撤
  const undoable = mine.filter((i) => i.live && i.runtime)
  const gtRuns = mine.filter((i) => i.op === 'gt.run').length
  // 对话里又跑了 GameTest：测试结果列表重取一次，好把结果对上
  useEffect(() => {
    if (gtRuns) d.reloadRuns()
    // 只看条数变没变
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [gtRuns])
  const counts = new Map<string, number>()
  for (const i of mine) counts.set(tagOf(i.op).label, (counts.get(tagOf(i.op).label) ?? 0) + 1)
  const countText = [...counts].map(([k, n]) => `${k} ${n}`).join(' · ')
  // 撤回本对话的全部：从新到旧一条条撤，有撤不了的照样往下撤，最后一起报
  const undoMine = () =>
    run('undo-mine', async () => {
      setConfirm(false)
      const failed: string[] = []
      for (const it of undoable)
        await ppost(project.id, 'undo', { id: it.id }).catch((e: Error) => failed.push(`${it.summary}（${e.message}）`))
      d.reloadAll()
      if (failed.length) toast.error(t('{m} 处没撤回：{why}', { m: failed.length, why: failed.join('；') }))
      else toast.success(t('撤回了 {n} 处修改', { n: undoable.length }))
    })
  return (
    <FoldCard
      icon={History}
      title={t('这个对话')}
      count={countText || undefined}
      summary={mine.length ? undefined : t('还没有用 UE 工具做过事')}
      open={open}
      onToggle={onToggle}
      actions={
        undoable.length > 1 ? (
          <BarAction icon={Undo2} label={t('全部撤回')} disabled={!!busy} onClick={() => setConfirm(true)} />
        ) : undefined
      }
    >
      {d.hist.data && !mine.length ? (
        <p className="ue:px-3 ue:py-3 ue:text-footnote ue:text-subtle">
          {t('Agent 在这个对话里改属性、跑 GameTest、执行 GM 和命令后，会列在这里，修改可以一键撤回')}
        </p>
      ) : (
        <ul className="ue:flex ue:flex-col ue:divide-y ue:divide-line">
          {mine.slice(0, SHOW).map((it) => (
            <ConvRow key={it.id} it={it} busy={!!busy} onUndo={() => d.undoOne(it)} go={go} />
          ))}
          {mine.length > SHOW && (
            <li>
              <button
                type="button"
                onClick={() => go('history')}
                className="ue:w-full ue:cursor-pointer ue:px-3 ue:py-2 ue:text-left ue:text-footnote ue:text-accent-text ue:hover:bg-hover"
              >
                {t('还有 {n} 条，在操作记录里看全部', { n: mine.length - SHOW })}
              </button>
            </li>
          )}
        </ul>
      )}
      <Confirm
        open={confirm}
        title={t('撤回这个对话的修改')}
        okText={t('全部撤回')}
        danger
        onOk={() => void undoMine()}
        onCancel={() => setConfirm(false)}
      >
        {t('把这个对话里还在生效的 {n} 处运行时修改按从新到旧撤回到改之前的值；改过的资源不在里面，在行里单独撤。', {
          n: undoable.length,
        })}
      </Confirm>
    </FoldCard>
  )
}

function ConvRow({
  it,
  busy,
  onUndo,
  go,
}: {
  it: HistoryItem
  busy: boolean
  onUndo: () => void
  go: (section: string, sub?: string) => void
}) {
  const { data: d } = useTaskData()
  const { cn } = h()
  const tag = tagOf(it.op)
  const gt = it.runId ? d.runs.find((r) => r.runId === it.runId) : undefined
  const gtTone: Tone | undefined = gt ? (gt.succeeded ? 'ok' : 'danger') : undefined
  return (
    <li className="ue:flex ue:items-start ue:gap-2 ue:px-3 ue:py-2">
      <span className="ue:w-10 ue:shrink-0 ue:pt-0.5 ue:text-caption ue:text-subtle ue:tabular-nums">
        {fmtTime(it.at).split(' ').pop()}
      </span>
      <Badge tone={!it.ok ? 'danger' : (gtTone ?? tag.tone)}>{tag.label}</Badge>
      <div className="ue:min-w-0 ue:flex-1">
        <div
          className={cn('ue:truncate ue:font-mono ue:text-footnote ue:text-fg', it.undone && 'ue:line-through')}
          title={it.summary}
        >
          {it.summary.split('\n')[0]}
        </div>
        {gt && (
          <div className={cn('ue:text-caption', gt.succeeded ? 'ue:text-success' : 'ue:text-danger')}>
            {gt.succeeded ? t('{n} 项全部通过', { n: gt.total }) : t('{f} / {n} 失败', { f: gt.failed, n: gt.total })}
            {gt.durationMs ? ` · ${Math.round(gt.durationMs / 1000)}s` : ''}
          </div>
        )}
        {it.error && <div className="ue:truncate ue:text-caption ue:text-danger">{it.error}</div>}
      </div>
      {gt?.scenario ? (
        <RowAction icon={FileSearch} label={t('报告')} onClick={() => go('gametest', runSub(gt.scenario!, gt.runId))} />
      ) : it.undo && !it.undone && it.ok ? (
        <RowAction icon={Undo2} label={t('撤回')} disabled={busy} onClick={onUndo} />
      ) : it.undone ? (
        <Badge>{t('已撤回')}</Badge>
      ) : null}
    </li>
  )
}

function RowAction({
  icon: Icon,
  label,
  onClick,
  disabled,
}: {
  icon: typeof Undo2
  label: string
  onClick: () => void
  disabled?: boolean
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className="ue:flex ue:h-6 ue:shrink-0 ue:cursor-pointer ue:items-center ue:gap-1 ue:rounded-md ue:px-1.5 ue:text-footnote ue:text-subtle ue:hover:bg-hover ue:hover:text-fg ue:disabled:opacity-50"
    >
      <Icon className="ue:h-3 ue:w-3" /> {label}
    </button>
  )
}
