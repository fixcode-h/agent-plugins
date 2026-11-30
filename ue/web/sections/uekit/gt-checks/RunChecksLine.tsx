import { Dices, Gauge, ScanSearch } from 'lucide-react'
import { h, t } from '../../../host.ts'
import { lintRuleLabel } from './ui-lint-rules.ts'

/** 报告里和「怎么跑的」有关的几项（GameTest 2.13.0）：随机种子、时间缩放、界面规范自动检查的汇总 */
export interface RunChecks {
  seed?: number
  seedFixed?: boolean
  timeScale?: number
  uiLint?: Record<string, unknown>
}

/**
 * 报告失败列表下面一行小字：种子（固定的写「固定」）、时间缩放；运行配置开了界面规范自动检查时，
 * 再列出查过几个界面、有几处问题和前几条。只记录，不影响结论
 */
export function RunChecksLine({ checks }: { checks: RunChecks }) {
  const { cn } = h()
  const lint = checks.uiLint
  const issues = Array.isArray(lint?.issues) ? (lint.issues as Record<string, unknown>[]) : []
  const total = typeof lint?.total === 'number' ? lint.total : issues.length
  const screens = typeof lint?.screens === 'number' ? lint.screens : 0
  return (
    <div className="ue:flex ue:flex-col ue:gap-1 ue:px-3.5 ue:pt-2 ue:text-caption ue:text-subtle">
      <div className="ue:flex ue:flex-wrap ue:items-center ue:gap-x-3 ue:gap-y-1">
        {checks.seed !== undefined && (
          <span className="ue:inline-flex ue:items-center ue:gap-1" title={t('gt.run seed 传这个数能原样重跑')}>
            <Dices className="ue:h-3 ue:w-3" />
            {checks.seedFixed ? t('随机种子 {s}（固定）', { s: checks.seed }) : t('随机种子 {s}', { s: checks.seed })}
          </span>
        )}
        {checks.timeScale !== undefined && (
          <span className="ue:inline-flex ue:items-center ue:gap-1">
            <Gauge className="ue:h-3 ue:w-3" />
            {t('时间 ×{n}', { n: checks.timeScale })}
          </span>
        )}
        {lint && (
          <span className={cn('ue:inline-flex ue:items-center ue:gap-1', total > 0 && 'ue:text-warning')}>
            <ScanSearch className="ue:h-3 ue:w-3" />
            {typeof lint.error === 'string'
              ? t('界面规范没查成：{e}', { e: lint.error })
              : total
                ? t('界面规范 {n} 处问题（查了 {s} 个界面）', { n: total, s: screens })
                : t('界面规范没问题（查了 {s} 个界面）', { s: screens })}
          </span>
        )}
      </div>
      {issues.slice(0, 5).map((x, i) => (
        <div key={i} className="ue:flex ue:min-w-0 ue:gap-1.5 ue:pl-4">
          <span className="ue:shrink-0 ue:text-warning">{lintRuleLabel(String(x.rule))}</span>
          <span className="ue:min-w-0 ue:truncate">
            {[x.screen, x.widget].filter(Boolean).map(String).join(' · ')} {String(x.message ?? '')}
          </span>
        </div>
      ))}
    </div>
  )
}
