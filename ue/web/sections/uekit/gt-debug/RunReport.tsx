import { Loader2 } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { GtPath, GtScript } from '../../../../shared/gt-script/index.ts'
import { h, t } from '../../../host.ts'
import { Badge, ErrorText } from '../../../ui.tsx'
import { loadRunReport, type GtEnvEvent, type GtPieInfo } from '../gt-run/types.ts'
import { EnvTimeline } from './EnvTimeline.tsx'
import { ms, StepIcon, type GtStep as ReportStep } from '../gt-run/step-parts.tsx'
import { titleOfKey } from './lookup.ts'
import { ReportValues } from './ReportValues.tsx'
import { groupPhases, listedSteps, outcomeOf, type TreeRow } from '../gt-rows/phases.ts'
import { PhaseRow, phaseSummary } from '../gt-rows/PhaseHead.tsx'

/**
 * 「报告」页：这次运行跑完后读 gt.report（协议第 11 节：每步带 id、path，块结束记一条 block），
 * 按执行顺序列出，失败的写原因、每步下面列调函数的返回值和这一步用到的变量当时的值（payload.vars，GameTest 1.11.2 起），
 * 按值树画、点开看（以前压成一行文字，对象和表看不全）；
 * 点一行选中那一步。跑着时不读（报告还没写完）
 */
export function RunReport({
  project,
  runId,
  active,
  doc,
  onSelect,
  disk,
}: {
  project: string
  runId?: string
  active: boolean
  /** 编辑器没连上：由面板从磁盘读报告 */
  disk?: boolean
  doc?: GtScript
  onSelect: (p: GtPath) => void
}) {
  const { cn } = h()
  const [steps, setSteps] = useState<ReportStep[]>()
  const [meta, setMeta] = useState<{ aborted?: string; pie?: GtPieInfo; env?: GtEnvEvent[] }>({})
  const [error, setError] = useState('')
  useEffect(() => {
    setSteps(undefined)
    setMeta({})
    setError('')
    if (!runId || active) return
    let off = false
    loadRunReport(project, runId, !!disk)
      .then((r) => {
        if (off) return
        setSteps(r.steps)
        setMeta({ ...(r.outcome === 'aborted' && { aborted: r.abortedReason ?? '' }), pie: r.pie, env: r.environment })
      })
      .catch((e: Error) => !off && setError(e.message))
    return () => {
      off = true
    }
  }, [project, runId, active, disk])

  if (!runId)
    return <p className="ue:p-4 ue:text-footnote ue:text-subtle">{t('还没在这里跑过：跑完后这里是这次运行的报告')}</p>
  if (active) return <p className="ue:p-4 ue:text-footnote ue:text-subtle">{t('跑完后出报告；跑着时看「运行记录」')}</p>
  if (error)
    return (
      <div className="ue:p-4">
        <ErrorText>{error}</ErrorText>
      </div>
    )
  if (!steps)
    return (
      <div className="ue:flex ue:justify-center ue:p-6 ue:text-subtle">
        <Loader2 className="ue:h-4 ue:w-4 ue:animate-spin" />
      </div>
    )
  // 附带 GM 外面包的那层（<路径>#hooks）不列：主步骤和每条附带 GM 各有一条记录
  const list = steps.filter((s) => !String(s.path ?? '').endsWith('#hooks'))
  const failed = list.filter((s) => s.status === 'failed' && !s.warn).length
  const warned = list.filter((s) => s.warn).length
  // 游戏中途被停（GameTest 2.10.0）只有报告顶层知道，每步记录里看不出来
  const outcome = meta.aborted !== undefined ? 'aborted' : outcomeOf(list)
  const firstBad = list.find((s) => s.status === 'failed' && !s.warn)
  const groups = groupPhases(list, {
    live: false,
    totals: doc && {
      setup: doc.setup?.length ?? 0,
      steps: doc.steps?.length ?? 0,
      teardown: doc.teardown?.length ?? 0,
    },
  })
  return (
    <div className="ue:flex ue:flex-col">
      <p
        className={cn(
          'ue:px-4 ue:py-2 ue:text-footnote',
          outcome === 'blocked' || outcome === 'aborted'
            ? 'ue:text-warning'
            : failed
              ? 'ue:text-danger'
              : 'ue:text-success',
        )}
      >
        {outcome === 'aborted'
          ? t('游戏中途被停止：测试没跑完')
          : outcome === 'blocked'
            ? t('前置不满足：测试没开始')
            : failed
              ? t('{n} 步失败', { n: failed })
              : t('全部通过')}
        {warned > 0 && <span className="ue:ml-2 ue:text-warning">{t('{n} 条警告', { n: warned })}</span>}
        {/* 按列出来的步数数：循环里同一步跑几轮只算一步（以前按记录条数，轮询一多就翻几倍） */}
        <span className="ue:ml-2 ue:text-subtle">{t('共 {n} 步', { n: listedSteps(list).length })}</span>
      </p>
      {outcome === 'aborted' && (
        <p className="ue:mx-4 ue:mb-2 ue:rounded-md ue:bg-warning/10 ue:px-3 ue:py-2 ue:text-footnote ue:text-fg">
          {meta.aborted || t('游戏被停止')}
          <span className="ue:block ue:text-subtle">{t('不代表脚本有错：直接重跑，预备段会自动重开游戏')}</span>
        </p>
      )}
      {meta.pie?.pie && <PieLine pie={meta.pie} />}
      {meta.env && (
        <EnvTimeline
          events={meta.env}
          stepName={(p) => {
            const s = list.find((x) => x.path === p)
            return s ? s.title || s.note || s.action : p
          }}
        />
      )}
      {outcome === 'blocked' && firstBad && (
        <p className="ue:mx-4 ue:mb-2 ue:rounded-md ue:bg-warning/10 ue:px-3 ue:py-2 ue:text-footnote ue:text-fg">
          <span className="ue:font-medium ue:text-warning">{firstBad.title || firstBad.note || firstBad.action}</span>
          {firstBad.message && ` · ${firstBad.message}`}
          <span className="ue:block ue:text-subtle">{t('先补上前置（配置、资源、环境）再跑，不要改测试脚本')}</span>
        </p>
      )}
      {groups.map((g) => (
        <section key={g.phase} className="ue:border-t ue:border-line/60 ue:px-2">
          {/* 游戏被停：被打断的那段不算失败，琥珀色写「被打断」 */}
          {outcome === 'aborted' && g.state === 'failed' ? (
            <PhaseRow phase={g.phase} state="blocked" summary={t('被打断（游戏停了）')} />
          ) : (
            <PhaseRow phase={g.phase} state={g.state} summary={phaseSummary(g.state, g.done, g.total)} />
          )}
          <ol className="ue:flex ue:flex-col">
            {g.rows.map((row, i) => (
              <ReportRow
                key={i}
                row={row}
                doc={doc}
                project={project}
                onSelect={onSelect}
                aborted={outcome === 'aborted'}
              />
            ))}
          </ol>
        </section>
      ))}
    </div>
  )
}

/** 循环、整块重做里同一步跑了几次：合成一行后在名字后面标「执行 N 次」（用户 2026-11-30） */
export function Times({ n }: { n?: number }) {
  if (!n || n < 2) return null
  return (
    <span
      data-gt-times={n}
      className="ue:ml-1.5 ue:shrink-0 ue:text-caption ue:text-subtle"
      title={t('循环里跑了 {n} 次，这里是最后一次的结果', { n })}
    >
      {t('执行 {n} 次', { n })}
    </span>
  )
}

/** 报告的一行：子脚本里的步骤（calls）、块里的步骤按层缩进；调用 / 块还没记录时（停在里面）只有占位 */
/** 预备段「确保游戏在跑」做了什么：沿用 / 开了 / 重开（原因） */
function PieLine({ pie }: { pie: GtPieInfo }) {
  const what =
    pie.pie === 'reused'
      ? t('沿用已在跑的游戏')
      : pie.pie === 'started'
        ? t('游戏没在跑，自动开了')
        : pie.pie === 'restarted'
          ? t('自动重开了游戏')
          : pie.pie === 'game'
            ? t('在独立游戏进程里跑')
            : pie.pie
  return (
    <p className="ue:px-4 ue:pb-2 ue:text-caption ue:text-subtle">
      {t('游戏：{what}', { what: what ?? '' })}
      {pie.why && `（${pie.why}）`}
      {pie.ms !== undefined && pie.pie !== 'reused' && ` · ${ms(pie.ms)}`}
    </p>
  )
}

function ReportRow({
  row,
  doc,
  project,
  onSelect,
  aborted,
}: {
  row: TreeRow<ReportStep>
  /** 这次游戏被停：失败的那步是被打断的，按警告画 */
  aborted?: boolean
  doc?: GtScript
  project: string
  onSelect: (p: GtPath) => void
}) {
  const { cn } = h()
  const s = row.step
  if (!s)
    return (
      <li className="ue:py-1 ue:pr-4 ue:text-footnote ue:text-muted" style={{ paddingLeft: 16 + row.depth * 18 }}>
        {row.kind === 'block'
          ? titleOfKey(doc, row.key).title || t('步骤 {name}', { name: row.key })
          : t('调用 {name}', { name: row.key })}
      </li>
    )
  // 子脚本里的步骤路径相对子脚本：不对到这份脚本的节点上
  const info = s.calls?.length ? { path: undefined, title: '' } : titleOfKey(doc, String(s.id ?? s.path ?? ''))
  const block = s.block === true
  // 附带 GM（<路径>.hooks.<组>.<序号>）缩在它那一步底下
  const hook = String(s.path ?? '').includes('.hooks.')
  const soft = s.warn || (aborted && s.status === 'failed')
  return (
    <li>
      <button
        type="button"
        disabled={!info.path}
        onClick={() => info.path && onSelect(info.path)}
        style={{ paddingLeft: 16 + (row.depth + (hook ? 1 : 0)) * 18 }}
        className={cn(
          'ue:flex ue:w-full ue:items-start ue:gap-2 ue:py-1.5 ue:pr-4 ue:text-left',
          info.path && 'ue:cursor-pointer ue:hover:bg-hover',
        )}
      >
        <span className="ue:mt-0.5 ue:shrink-0">
          <StepIcon s={soft ? 'warned' : s.status} />
        </span>
        <span className="ue:flex ue:min-w-0 ue:flex-1 ue:flex-col">
          <span className={cn('ue:truncate ue:text-footnote', block ? 'ue:text-muted' : 'ue:text-fg')}>
            {info.path ? info.title : s.title || s.note || s.action}
            {block && s.action !== 'call' && ` · ${t('整块')}`}
            <Times n={row.times} />
            {s.auto && (
              <span className="ue:ml-1.5 ue:inline-flex ue:align-middle">
                <Badge tone="muted" title={t('GameTest 自己加的步骤，脚本里没有')}>
                  {t('自动')}
                </Badge>
              </span>
            )}
          </span>
          {s.auto && s.status !== 'failed' && s.message && (
            <span className="ue:text-caption ue:text-subtle ue:break-words">{s.message}</span>
          )}
          {s.status === 'failed' && s.message && (
            <span className={cn('ue:text-caption ue:break-words', soft ? 'ue:text-warning' : 'ue:text-danger')}>
              {s.message}
            </span>
          )}
        </span>
        <span className="ue:shrink-0 ue:font-mono ue:text-caption ue:text-subtle">
          {ms(s.durationMs)}
          {!!s.pausedMs && (
            <span
              className="ue:ml-1.5 ue:text-run"
              title={t('这一步中途被打断了 {d}（断点、长加载或对话框），这段时间不算用时和超时', { d: ms(s.pausedMs) })}
            >
              {t('停了 {d}', { d: ms(s.pausedMs) })}
            </span>
          )}
        </span>
      </button>
      <ReportValues project={project} payload={s.payload} />
    </li>
  )
}
