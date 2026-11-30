import { Check, Play, Stethoscope } from 'lucide-react'
import type { EditOp } from '../../../../shared/gt-script/edit-ops.ts'
import type { GtFix } from '../../../../shared/gt-run/fix.ts'
import { h, t } from '../../../host.ts'
import { failCategoryLabel } from '../gt-run/fail-category.ts'

/** 套用改法：edits 改脚本；from 给了就存盘后从这一步接着跑 */
export type ApplyFix = (edits: EditOp[], from?: string) => void

/**
 * 报告里「为什么失败、怎么改」（全面审视 T1 / A1，GameTest 2.13.0 的 payload.triage）：失败类别 + 为什么这么判 + 下一步，
 * 找不到对象时列屏上最像的几个控件（差在哪、推荐引用此刻命中几个），点「套用」把这一步的引用换成它，
 * 「套用并从这步跑」换完存盘、从这一步开始跑。改法和 Agent 拿到的 fix.edits 是同一份（shared/gt-run/fix.ts）
 */
export function FixCandidates({ fix, onApply }: { fix: GtFix; onApply?: ApplyFix }) {
  const { cn, ui } = h()
  const v = fix.value
  return (
    <div
      data-gt-fix={fix.category}
      className="ue:mx-3 ue:mt-2 ue:rounded-lg ue:border ue:border-line ue:px-2.5 ue:py-2"
    >
      <div className="ue:flex ue:min-w-0 ue:items-center ue:gap-1.5 ue:text-footnote">
        <Stethoscope className="ue:h-3.5 ue:w-3.5 ue:shrink-0 ue:text-accent" />
        <span className="ue:shrink-0 ue:rounded ue:bg-sel ue:px-1.5 ue:text-caption ue:text-fg">
          {failCategoryLabel(fix.category)}
        </span>
        {fix.why && <span className="ue:min-w-0 ue:truncate ue:text-fg">{fix.why}</span>}
      </div>
      {fix.next && <p className="ue:mt-1 ue:ml-5 ue:text-caption ue:break-words ue:text-muted">{fix.next}</p>}
      {v && (
        <p className="ue:mt-1 ue:ml-5 ue:text-caption ue:break-words ue:text-muted">
          {t('实际值：')}
          <span className="ue:font-mono ue:text-fg">{JSON.stringify(v.actual) ?? '—'}</span>
          {v.say && <span className="ue:ml-1.5 ue:text-subtle">{v.say}</span>}
        </p>
      )}
      {fix.options.length > 0 && (
        <div className="ue:mt-1.5 ue:ml-5 ue:flex ue:flex-col ue:gap-1">
          <span className="ue:text-caption ue:text-subtle">{t('屏上相近的控件')}</span>
          {fix.options.map((o, i) => {
            const c = o.candidate
            const diff = Array.isArray(c.diff) ? c.diff.join('；') : c.diff
            return (
              <div
                key={i}
                data-gt-candidate={i}
                className="ue:flex ue:min-w-0 ue:flex-wrap ue:items-center ue:gap-x-2 ue:gap-y-0.5 ue:rounded-md ue:bg-sel/40 ue:px-2 ue:py-1"
              >
                {/* 名字和差别占满一行，按钮放第二行右边：右栏窄时名字不被两个按钮挤成省略号 */}
                <div className="ue:flex ue:min-w-0 ue:basis-full ue:flex-col">
                  <span className="ue:min-w-0 ue:truncate ue:text-footnote ue:text-fg">
                    {c.name}
                    {c.class && <span className="ue:ml-1 ue:text-subtle">{c.class}</span>}
                    {c.text && <span className="ue:ml-1.5 ue:text-muted">「{c.text}」</span>}
                  </span>
                  {(diff || c.matches !== undefined) && (
                    <span className="ue:min-w-0 ue:truncate ue:text-caption ue:text-subtle">
                      {[diff, c.matches !== undefined && c.matches !== 1 && t('这个引用命中 {n} 个', { n: c.matches })]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                  )}
                </div>
                {onApply && (
                  <div className="ue:ml-auto ue:flex ue:gap-1">
                    <ui.Button size="sm" variant="ghost" onClick={() => onApply(o.edits)}>
                      <Check className="ue:h-3.5 ue:w-3.5" />
                      {t('套用')}
                    </ui.Button>
                    {fix.at && (
                      <ui.Button
                        size="sm"
                        variant="ghost"
                        className={cn('ue:text-accent')}
                        onClick={() => onApply(o.edits, fix.at)}
                      >
                        <Play className="ue:h-3.5 ue:w-3.5" />
                        {t('套用并从这步跑')}
                      </ui.Button>
                    )}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
