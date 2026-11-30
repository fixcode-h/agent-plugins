import { ChevronRight, CircleX, LocateFixed } from 'lucide-react'
import { t } from '../../../host.ts'
import { durText } from '../gt-rows/tree-view.ts'

export interface FailItem {
  /** 定位用：data-gt-row 的值 */
  id: string
  /** 段 › 块 …（不含这一步自己） */
  crumbs: string[]
  title: string
  message?: string
  ms?: number
}

/**
 * 报告最上面的「失败的 N 步」（用户 2026-11-30：几十步里只有两步失败时，展开后先看到的是全部通过的预备段，
 * 失败的埋在中间要滚半天）：段 › 块 › 步骤 + 原因，点「定位」展开所在的段和块、滚过去闪一下。全部通过时不出现
 */
export function FailList({ items, onLocate }: { items: FailItem[]; onLocate: (id: string) => void }) {
  if (!items.length) return null
  return (
    <div
      data-gt-fails={items.length}
      className="ue:mx-3 ue:mt-2 ue:overflow-hidden ue:rounded-lg ue:border ue:border-danger/30 ue:bg-danger/5"
    >
      <div className="ue:flex ue:items-center ue:gap-1.5 ue:px-2.5 ue:py-1.5 ue:text-footnote ue:font-medium ue:text-danger">
        <CircleX className="ue:h-3.5 ue:w-3.5 ue:shrink-0" />
        {t('失败的 {n} 步', { n: items.length })}
      </div>
      {items.map((x) => (
        <div key={x.id} className="ue:flex ue:items-start ue:gap-2 ue:border-t ue:border-danger/15 ue:px-2.5 ue:py-1.5">
          <CircleX className="ue:mt-0.5 ue:h-3.5 ue:w-3.5 ue:shrink-0 ue:text-danger" />
          <div className="ue:flex ue:min-w-0 ue:flex-1 ue:flex-col ue:gap-0.5">
            <span className="ue:flex ue:min-w-0 ue:items-center ue:gap-1 ue:text-footnote">
              {x.crumbs.map((c, i) => (
                <span key={i} className="ue:flex ue:shrink-0 ue:items-center ue:gap-1 ue:text-subtle">
                  {c}
                  <ChevronRight className="ue:h-3 ue:w-3 ue:opacity-60" />
                </span>
              ))}
              <span className="ue:min-w-0 ue:truncate ue:font-medium ue:text-fg">{x.title}</span>
            </span>
            {x.message && <span className="ue:text-caption ue:break-words ue:text-danger">{x.message}</span>}
          </div>
          <span className="ue:shrink-0 ue:font-mono ue:text-caption ue:text-subtle">{durText(x.ms)}</span>
          <button
            type="button"
            data-gt-locate={x.id}
            onClick={() => onLocate(x.id)}
            className="ue:flex ue:shrink-0 ue:items-center ue:gap-1 ue:rounded-md ue:px-1.5 ue:text-caption ue:text-accent ue:hover:bg-accent-soft"
          >
            <LocateFixed className="ue:h-3 ue:w-3" />
            {t('定位')}
          </button>
        </div>
      ))}
    </div>
  )
}
