import { CalendarClock, CircleCheck, CircleX, Clock, Grid3x3, Loader2, Play, RefreshCw, Shuffle, CircleAlert } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { GtCoverage } from '../../../../shared/gt-stats/coverage.ts'
import { MATRIX_COLS, type GtAgentError, type GtOverview as Data, type GtOverviewLine } from '../../../../shared/gt-stats/overview.ts'
import { ppost } from '../../../api.ts'
import { h, t } from '../../../host.ts'
import { useGtAgentChat } from '../gt-author/useGtAgentChat.tsx'
import { ms } from '../gt-run/step-parts.tsx'
import { Card, Legend, MatrixRow, Tile } from './parts.tsx'
import { useGtSchedules } from './schedules.ts'
import { AgentErrors, categoryLabel, Coverage, NewBroken } from './side.tsx'

type Overview = Data & { suggest: GtAgentError[] }

const pct = (v?: number) => (v === undefined ? '—' : `${Math.round(v * 100)}%`)

/**
 * GameTest 页左栏「总览」页签的右侧（GameTest 全面审视 M1 / M4 / A7 / T2，效果图 3）：
 * 上面 5 个数，主体是脚本 × 最近 14 次的矩阵，右侧这一轮新坏的和 Agent 常错，下面覆盖。
 * 数据都从磁盘读（编辑器没开也能看）；有 run 跑完时 GameTest 页的历史会刷新，refresh 跟着变，这里重新要一次
 */
export function GtOverview({
  project,
  tags,
  refresh,
  live,
  onOpen,
  onRunTag,
}: {
  project: string
  /** 场景里出现过的 tag 和场景数 */
  tags: [string, number][]
  /** 变了就重新要（GameTest 页的历史对象） */
  refresh: unknown
  live: boolean
  onOpen: (scenario: string, runId?: string) => void
  /** 「现在跑一轮」：tag 为空跑全部场景 */
  onRunTag?: (tag: string) => void
}) {
  const { ui, toast, hooks } = h()
  const nav = hooks.useNav()
  const agent = useGtAgentChat()
  const [tag, setTag] = useState('')
  const [data, setData] = useState<Overview>()
  const [cov, setCov] = useState<GtCoverage & { notes?: string[] }>()
  const [covBusy, setCovBusy] = useState(false)
  const [n, setN] = useState(0)
  const schedules = useGtSchedules(project)

  useEffect(() => {
    let off = false
    ppost<Overview>(project, 'ext/gt/overview', { tag }).then(
      (r) => !off && setData(r),
      (e: Error) => !off && toast.error(e.message),
    )
    return () => {
      off = true
    }
    // toast 每次渲染是新函数
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [project, tag, refresh, n])

  // 覆盖要读全部 WBP 和 GM，慢一些：单独要，不挡上面
  useEffect(() => {
    let off = false
    setCovBusy(true)
    ppost<GtCoverage & { notes?: string[] }>(project, 'ext/gt/coverage', {})
      .then((r) => !off && setCov(r), () => undefined)
      .finally(() => !off && setCovBusy(false))
    return () => {
      off = true
    }
  }, [project, refresh, n])

  const ask = (l: GtOverviewLine) => {
    const c = l.cells[0]
    agent.start(
      [
        `回归里新坏的 GameTest 脚本：${l.scenario}${l.row ? `（按表跑的行「${l.row}」）` : ''}，上一次通过、这一次失败。`,
        c?.runId ? `这次的 runId：${c.runId}，先 ue_gametest action=report 看报告。` : '',
        c?.step ? `失败在第 ${c.step} 步：${c.message ?? ''}` : '',
        l.category ? `失败类别：${l.category}。` : '',
        '判断是游戏改坏了还是脚本过时了：游戏的问题报告给我，不要改游戏代码；脚本过时就改脚本并重跑确认。',
      ]
        .filter(Boolean)
        .join('\n'),
    )
  }

  const tot = data?.totals
  const lines = data?.lines ?? []
  const broken = lines.filter((l) => l.state === 'newBroken')
  const sched = schedules.filter((s) => !tag || s.tag === tag)
  return (
    <div className="ue:flex ue:min-h-0 ue:flex-1 ue:flex-col ue:overflow-auto">
      <header className="ue:flex ue:flex-wrap ue:items-center ue:gap-2 ue:border-b ue:border-line ue:px-4 ue:py-2.5">
        <span className="ue:text-body ue:font-medium ue:text-fg">{t('回归总览')}</span>
        <ui.Select
          size="sm"
          aria-label={t('按标签看')}
          className="ue:w-44"
          value={tag}
          options={[
            { value: '', label: t('全部脚本') },
            ...tags.map(([x, c]) => ({ value: x, label: `${x}（${c}）` })),
          ]}
          onChange={(e: { target: { value: string } }) => setTag(e.target.value)}
        />
        <span className="ue:ml-auto" />
        {sched.length ? (
          sched.slice(0, 2).map((s) => (
            <button
              key={s.id}
              type="button"
              onClick={() => nav.go({ page: 'schedules' })}
              className="ue:flex ue:h-8 ue:cursor-pointer ue:items-center ue:gap-1.5 ue:rounded-lg ue:border ue:border-line ue:px-2.5 ue:text-footnote ue:text-muted ue:hover:bg-hover"
              title={t('在「计划」里改')}
            >
              <CalendarClock className="ue:h-3.5 ue:w-3.5" />
              {s.label}
            </button>
          ))
        ) : (
          <ui.Button
            size="sm"
            variant="secondary"
            onClick={() => {
              nav.go({ page: 'schedules' })
              toast.success(t('新建计划，「跑什么」里选「跑 GameTest 回归集」'))
            }}
          >
            <CalendarClock className="ue:h-3.5 ue:w-3.5" />
            {t('定时回归…')}
          </ui.Button>
        )}
        <ui.IconButton icon={RefreshCw} size="sm" label={t('刷新')} onClick={() => setN((x) => x + 1)} />
        {onRunTag && (
          <ui.Button size="sm" disabled={!live} onClick={() => onRunTag(tag)} title={live ? undefined : t('编辑器没连上')}>
            <Play className="ue:h-3.5 ue:w-3.5" />
            {t('现在跑一轮')}
          </ui.Button>
        )}
      </header>
      {!data ? (
        <div className="ue:flex ue:justify-center ue:p-8 ue:text-subtle">
          <Loader2 className="ue:h-4 ue:w-4 ue:animate-spin" />
        </div>
      ) : (
        <div className="ue:flex ue:flex-col ue:gap-3 ue:p-4">
          <div className="ue:grid ue:grid-cols-2 ue:gap-3 ue:lg:grid-cols-5">
            <Tile
              icon={CircleCheck}
              label={t('最近一轮通过率')}
              value={pct(tot?.passRate)}
              sub={
                tot?.lastAt
                  ? t('{at} · {n} 条里 {p} 条过', {
                      at: new Date(tot.lastAt).toLocaleString(),
                      n: tot.lines,
                      p: tot.passed,
                    })
                  : t('还没有运行记录')
              }
            />
            <Tile
              icon={CircleX}
              tone={tot?.failed ? 'ue:text-danger' : undefined}
              label={t('失败')}
              value={tot?.failed ?? 0}
              sub={t('新坏 {a} · 一直红 {b}', { a: tot?.newBroken ?? 0, b: tot?.alwaysRed ?? 0 })}
            />
            <Tile
              icon={Shuffle}
              tone={tot?.flaky ? 'ue:text-warning' : undefined}
              label={t('时好时坏')}
              value={tot?.flaky ?? 0}
              sub={t('同一版脚本有过有不过')}
            />
            <Tile
              icon={CircleAlert}
              label={t('前置不满足 / 被停止')}
              value={`${tot?.blocked ?? 0} / ${tot?.aborted ?? 0}`}
              sub={t('不算失败，单独看')}
            />
            <Tile
              icon={Clock}
              label={t('总耗时')}
              value={ms(tot?.durationMs)}
              sub={
                tot?.prevDurationMs !== undefined
                  ? t('上一轮 {d}', { d: ms(tot.prevDurationMs) })
                  : t('最近一轮各脚本耗时之和')
              }
            />
          </div>
          <div className="ue:grid ue:gap-3 ue:xl:grid-cols-[minmax(0,1fr)_340px]">
            <Card icon={Grid3x3} title={t('结果矩阵')} right={<Legend />}>
              <div className="ue:grid ue:h-7 ue:grid-cols-[minmax(0,1fr)_auto_48px_56px] ue:items-center ue:gap-3 ue:px-4 ue:text-caption ue:text-subtle">
                <span>{t('脚本 · 最近 {n} 次（左旧右新）', { n: MATRIX_COLS })}</span>
                <span />
                <span className="ue:text-right">{t('通过率')}</span>
                <span className="ue:text-right">{t('耗时')}</span>
              </div>
              {lines.length ? (
                lines.map((l) => <MatrixRow key={l.key} line={l} cols={MATRIX_COLS} onOpen={onOpen} />)
              ) : (
                <p className="ue:border-t ue:border-line/55 ue:px-4 ue:py-6 ue:text-center ue:text-footnote ue:text-subtle">
                  {tag ? t('带「{t}」标签的脚本还没有运行记录', { t: tag }) : t('还没有脚本跑过：跑一轮后这里出矩阵')}
                </p>
              )}
            </Card>
            <div className="ue:flex ue:min-w-0 ue:flex-col ue:gap-3">
              <NewBroken lines={broken} onOpen={onOpen} onAsk={agent.available ? ask : undefined} />
              <AgentErrors
                stats={data.agent}
                suggest={data.suggest}
                onSuggest={agent.available ? (p) => agent.start(p) : undefined}
              />
            </div>
          </div>
          <Coverage cov={cov} loading={covBusy} />
        </div>
      )}
      {agent.dialog}
    </div>
  )
}

export { categoryLabel }
