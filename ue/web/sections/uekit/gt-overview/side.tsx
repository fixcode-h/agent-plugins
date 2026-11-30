import { Bug, Sparkles, Target, TriangleAlert } from 'lucide-react'
import { useState } from 'react'
import type { GtCoverage, GtCoverageGroup } from '../../../../shared/gt-stats/coverage.ts'
import {
  skillSuggestPrompt,
  type GtAgentError,
  type GtAgentStats,
  type GtOverviewLine,
} from '../../../../shared/gt-stats/overview.ts'
import { h, t } from '../../../host.ts'
import { Bar, Card } from './parts.tsx'

/** 失败类别（包 C 的 T1）的说法；认不出的原样显示 */
const CATEGORY: Record<string, () => string> = {
  env: () => t('环境类'),
  locate: () => t('定位类'),
  timeout: () => t('超时类'),
  value: () => t('取值类'),
  script: () => t('脚本类'),
  crash: () => t('崩溃'),
  unknown: () => t('没归类'),
}
export const categoryLabel = (c: string) => CATEGORY[c]?.() ?? c

/** 「这一轮新坏的」：上一次过、这一次没过，带第几步和原因，「让 Agent 看」开对话 */
export function NewBroken({
  lines,
  onOpen,
  onAsk,
}: {
  lines: GtOverviewLine[]
  onOpen: (scenario: string, runId?: string) => void
  onAsk?: (line: GtOverviewLine) => void
}) {
  const { ui } = h()
  return (
    <Card icon={TriangleAlert} title={t('这一轮新坏的')} right={t('上一次过、这一次没过')}>
      {lines.length ? (
        lines.map((l) => {
          const c = l.cells[0]
          return (
            <div key={l.key} className="ue:flex ue:flex-col ue:gap-1.5 ue:border-t ue:border-line/55 ue:px-4 ue:py-2.5 ue:first:border-t-0">
              <div className="ue:flex ue:items-center ue:gap-2 ue:text-body">
                <span className="ue:truncate ue:text-fg">
                  {l.name}
                  {l.row && <span className="ue:ml-1.5 ue:font-mono ue:text-muted">{l.row}</span>}
                </span>
                {l.category && (
                  <span className="ue:shrink-0 ue:rounded-(--c-badge-radius) ue:bg-hover ue:px-1.5 ue:text-caption ue:text-muted">
                    {categoryLabel(l.category)}
                  </span>
                )}
                {c?.step ? (
                  <span className="ue:ml-auto ue:shrink-0 ue:text-footnote ue:text-subtle">
                    {t('第 {n} 步', { n: c.step })}
                  </span>
                ) : null}
              </div>
              {c?.message && <p className="ue:line-clamp-2 ue:text-footnote ue:text-subtle">{c.message}</p>}
              <div className="ue:flex ue:gap-2">
                <ui.Button size="sm" variant="secondary" onClick={() => onOpen(l.scenario, c?.runId)}>
                  {t('看报告')}
                </ui.Button>
                {onAsk && (
                  <ui.Button size="sm" variant="secondary" onClick={() => onAsk(l)}>
                    <Sparkles className="ue:h-3.5 ue:w-3.5" />
                    {t('让 Agent 看')}
                  </ui.Button>
                )}
              </div>
            </div>
          )
        })
      ) : (
        <p className="ue:px-4 ue:py-5 ue:text-center ue:text-footnote ue:text-subtle">{t('没有新坏的')}</p>
      )}
    </Card>
  )
}

/** 「Agent 常错」（A7）：最近 7 天 validate 报得最多的错误码，出现 3 次以上的能一键让 Agent 补进技能 */
export function AgentErrors({
  stats,
  suggest,
  onSuggest,
}: {
  stats: GtAgentStats
  suggest: GtAgentError[]
  onSuggest?: (prompt: string) => void
}) {
  const { ui } = h()
  const max = Math.max(1, ...stats.top.map((x) => x.count))
  const cats = Object.entries(stats.failCats).sort((a, b) => b[1] - a[1])
  return (
    <Card icon={Bug} title={t('Agent 常错（最近 {n} 天）', { n: stats.days })}>
      {stats.top.length ? (
        stats.top.map((x) => (
          <div
            key={x.code}
            title={x.example}
            className="ue:grid ue:h-8 ue:grid-cols-[minmax(0,1fr)_96px_28px] ue:items-center ue:gap-3 ue:border-t ue:border-line/55 ue:px-4 ue:text-footnote ue:first:border-t-0"
          >
            <span className="ue:truncate ue:font-mono ue:text-fg">{x.code}</span>
            <Bar value={x.count / max} tone="ue:bg-danger/70" />
            <span className="ue:text-right ue:text-muted ue:tabular-nums">{x.count}</span>
          </div>
        ))
      ) : (
        <p className="ue:px-4 ue:py-4 ue:text-center ue:text-footnote ue:text-subtle">
          {t('最近 {n} 天 Agent 校验没有报错', { n: stats.days })}
        </p>
      )}
      <div className="ue:flex ue:flex-col ue:gap-1 ue:border-t ue:border-line ue:px-4 ue:py-2.5 ue:text-footnote ue:text-subtle">
        <span>
          {t('校验 {v} 次（没过 {f} 次）· 跑 {r} 次', {
            v: stats.validates,
            f: stats.validateFails,
            r: stats.runs,
          })}
          {cats.length > 0 && ` · ${t('失败')} ${cats.map(([c, n]) => `${categoryLabel(c)} ${n}`).join('、')}`}
        </span>
        {stats.firstPass && (
          <span>
            {t('{n} 份脚本到第一次通过：平均校验没过 {v} 次、跑 {r} 次', {
              n: stats.firstPass.scripts,
              v: stats.firstPass.validateFails,
              r: stats.firstPass.runs,
            })}
          </span>
        )}
        {suggest.length > 0 && onSuggest && (
          <span className="ue:flex ue:items-center ue:gap-2">
            <span className="ue:min-w-0 ue:flex-1">
              {t('{n} 种错误出现 3 次以上，可以补进技能', { n: suggest.length })}
            </span>
            <ui.Button size="sm" variant="secondary" onClick={() => onSuggest(skillSuggestPrompt(suggest, stats.days))}>
              <Sparkles className="ue:h-3.5 ue:w-3.5" />
              {t('让 Agent 出技能补充建议')}
            </ui.Button>
          </span>
        )}
      </div>
    </Card>
  )
}

function CoverageRow({ label, g, onList }: { label: string; g: GtCoverageGroup; onList: () => void }) {
  const { ui } = h()
  return (
    <div className="ue:grid ue:min-h-11 ue:grid-cols-[80px_minmax(0,1fr)_auto_auto] ue:items-center ue:gap-3 ue:border-t ue:border-line/55 ue:px-4 ue:text-footnote ue:first:border-t-0">
      <span className="ue:text-fg">{label}</span>
      <Bar value={g.total ? g.touched / g.total : 0} />
      <span className="ue:text-muted ue:tabular-nums">
        {t('{a} / {b} 被测试碰过', { a: g.touched, b: g.total })}
      </span>
      <ui.Button size="sm" variant="secondary" disabled={!g.untouchedCount} onClick={onList}>
        {t('看没碰过的 {n} 个', { n: g.untouchedCount })}
      </ui.Button>
    </div>
  )
}

/** 覆盖地图（T2）：只算碰过；点「看没碰过的」弹出清单 */
export function Coverage({ cov, loading }: { cov?: GtCoverage & { notes?: string[] }; loading: boolean }) {
  const { ui } = h()
  const [list, setList] = useState<{ title: string; g: GtCoverageGroup }>()
  return (
    <Card
      icon={Target}
      title={t('覆盖（只算碰过）')}
      right={
        cov
          ? t('按跑过的 {n} 份脚本里引用的 WBP 和 GM 统计', { n: cov.scripts })
          : loading
            ? t('统计中…')
            : undefined
      }
    >
      {cov ? (
        <>
          <CoverageRow label={t('界面 WBP')} g={cov.wbp} onList={() => setList({ title: t('没被测试碰过的界面'), g: cov.wbp })} />
          <CoverageRow label="GM" g={cov.gm} onList={() => setList({ title: t('没被测试碰过的 GM'), g: cov.gm })} />
          {cov.notes?.map((n) => (
            <p key={n} className="ue:border-t ue:border-line/55 ue:px-4 ue:py-2 ue:text-footnote ue:text-warning">
              {n}
            </p>
          ))}
        </>
      ) : (
        <p className="ue:px-4 ue:py-4 ue:text-center ue:text-footnote ue:text-subtle">{loading ? t('统计中…') : '—'}</p>
      )}
      {list && (
        <ui.Modal
          open
          size="md"
          onOpenChange={(o: boolean) => !o && setList(undefined)}
          title={list.title}
          description={
            list.g.untouchedCount > list.g.untouched.length
              ? t('共 {n} 个，列出前 {m} 个', { n: list.g.untouchedCount, m: list.g.untouched.length })
              : t('共 {n} 个', { n: list.g.untouchedCount })
          }
        >
          <ul className="ue:max-h-[60vh] ue:overflow-auto ue:font-mono ue:text-footnote ue:text-fg">
            {list.g.untouched.map((x) => (
              <li key={x} className="ue:border-t ue:border-line/55 ue:px-1 ue:py-1 ue:first:border-t-0">
                {x}
              </li>
            ))}
          </ul>
        </ui.Modal>
      )}
    </Card>
  )
}
