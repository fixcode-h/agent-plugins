import { Bug, Copy, FilePlus, Shuffle } from 'lucide-react'
import { useState } from 'react'
import { copyText } from '@panel/web/src/components/ui/item-menu'
import { h, t } from '../../../../host.ts'
import { Badge } from '../../../../ui.tsx'
import { useEditCtx } from '../../gt-edit/ctx.ts'
import { libOp } from '../../gt-library.ts'
import { registerPayloadView, type PayloadViewProps } from '../payload-views.ts'
import { exploreOf, reproScript, type ExploreResult } from './explore-result.ts'

/** 问题种类 → 给人看的名字（监视器以后加的种类没登记时显示原名） */
const KIND: Record<string, () => string> = {
  error: () => t('报错'),
  lua: () => t('Lua 报错'),
  ensure: () => t('Ensure'),
  hitch: () => t('卡顿'),
  stuck: () => t('返回键退不出'),
  world: () => t('世界没了'),
}
const kindName = (k: string) => KIND[k]?.() ?? k

const ENDED: Record<string, () => string> = {
  clicks: () => t('点满次数'),
  seconds: () => t('到时间'),
  problem: () => t('发现问题后停下'),
  scopeClosed: () => t('界面被关掉'),
  noCandidates: () => t('没有能点的控件'),
}

const dirOf = (p?: string) => (p && p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '')
const baseName = (p?: string) => (p ?? '').replace(/^.*\//, '').replace(/\.json$/i, '')

/**
 * 乱点冒烟的结果（GameTest 动作 explore）：点了多少、发现了什么、最短复现几下；
 * 「存成脚本」照当前脚本抄一份、乱点那步换成复现子图，放在同一个文件夹（场景库的 create，UE 没连着也能存）
 */
function ExploreView({ payload, at, compact }: PayloadViewProps) {
  const e = exploreOf(payload)
  if (!e) return null
  return compact ? <ExploreLine e={e} /> : <ExploreFull e={e} at={at} />
}

/** 报告里：一行数字 + 每个问题一行 */
function ExploreLine({ e }: { e: ExploreResult }) {
  return (
    <div className="ue:flex ue:flex-col ue:gap-0.5 ue:text-caption" data-gt-explore>
      <span className="ue:text-subtle">{headText(e)}</span>
      {e.problems.map((p, i) => (
        <span key={i} className="ue:flex ue:min-w-0 ue:gap-1.5">
          <span className="ue:shrink-0 ue:text-danger">{kindName(p.kind)}</span>
          <span className="ue:min-w-0 ue:truncate ue:text-muted" title={p.message}>
            {t('第 {n} 下之后：{m}', { n: p.atClick, m: p.message })}
          </span>
        </span>
      ))}
    </div>
  )
}

const headText = (e: ExploreResult) =>
  t('乱点 {n} 下 · {d} 个控件 · 返回键 {b} 次 · {s} 秒', {
    n: e.clicks,
    d: e.distinct ?? 0,
    b: e.backs ?? 0,
    s: e.seconds ?? 0,
  })

function ExploreFull({ e, at }: { e: ExploreResult; at?: PayloadViewProps['at'] }) {
  const { ui, toast } = h()
  const ctx = useEditCtx()
  const [saving, setSaving] = useState(false)
  const steps = e.repro?.steps ?? []
  const save = async () => {
    setSaving(true)
    try {
      const name = t('{s} 乱点复现', { s: ctx.doc?.name || baseName(ctx.path) || t('脚本') })
      const doc = reproScript(ctx.doc, at, e, t('复现：{k}', { k: kindName(e.problems[0]?.kind ?? '') }))
      const r = await libOp<{ path: string }>(ctx.project, ctx.root, 'create', { dir: dirOf(ctx.path), name, doc })
      ctx.onCreated?.()
      toast.success(t('已存成 {p}，修好之前跑它会报同样的问题', { p: r.path }))
    } catch (x) {
      toast.error((x as Error).message)
    } finally {
      setSaving(false)
    }
  }
  return (
    <section className="ue:flex ue:flex-col ue:gap-2" data-gt-explore>
      <div className="ue:flex ue:items-center ue:gap-1.5 ue:text-caption ue:text-subtle">
        <Shuffle className="ue:h-3.5 ue:w-3.5" />
        <span className="ue:min-w-0 ue:truncate">{headText(e)}</span>
        {e.endedBy && <span className="ue:ml-auto ue:shrink-0">{ENDED[e.endedBy]?.() ?? e.endedBy}</span>}
      </div>
      {e.problems.length === 0 ? (
        <p className="ue:text-footnote ue:text-success">
          {t('没发现问题')}
          {e.denied ? t('（黑名单挡掉 {n} 个控件没点）', { n: e.denied }) : ''}
        </p>
      ) : (
        <div className="ue:flex ue:flex-col ue:rounded-(--c-row-radius) ue:border ue:border-line ue:bg-card">
          {e.problems.map((p, i) => (
            <div
              key={i}
              className="ue:flex ue:items-start ue:gap-2 ue:border-b ue:border-line ue:px-2.5 ue:py-1.5 ue:last:border-b-0"
            >
              <Bug className="ue:mt-0.5 ue:h-3.5 ue:w-3.5 ue:shrink-0 ue:text-danger" />
              <div className="ue:flex ue:min-w-0 ue:flex-col ue:gap-0.5">
                <span className="ue:flex ue:items-center ue:gap-1.5">
                  <Badge tone="danger">{kindName(p.kind)}</Badge>
                  <span className="ue:text-caption ue:text-subtle">{t('第 {n} 下之后', { n: p.atClick })}</span>
                </span>
                <span className="ue:text-footnote ue:break-words ue:text-fg">{p.message}</span>
              </div>
            </div>
          ))}
        </div>
      )}
      {steps.length > 0 && (
        <div className="ue:flex ue:flex-col ue:gap-1.5">
          <span className="ue:text-caption ue:text-subtle">
            {t('最短复现 {n} 下（从上次回到起始界面算起）', { n: e.repro?.moves ?? 0 })}
            {e.repro?.note ? ` · ${e.repro.note}` : ''}
          </span>
          <ol className="ue:flex ue:flex-col ue:gap-0.5 ue:pl-1 ue:text-caption ue:text-muted">
            {steps
              .filter((s) => s.action !== 'wait')
              .map((s, i) => (
                <li key={i} className="ue:truncate">
                  {i + 1}. {String(s.title ?? s.action)}
                  {s.note ? ` · ${String(s.note)}` : ''}
                </li>
              ))}
          </ol>
          <div className="ue:flex ue:flex-wrap ue:gap-1.5">
            {ctx.doc && (
              <ui.Button size="sm" variant="secondary" disabled={saving} onClick={() => void save()}>
                <FilePlus className="ue:h-3.5 ue:w-3.5" /> {t('存成脚本')}
              </ui.Button>
            )}
            <ui.Button size="sm" variant="ghost" onClick={() => copyText(JSON.stringify(steps, null, 2))}>
              <Copy className="ue:h-3.5 ue:w-3.5" /> {t('复制复现步骤')}
            </ui.Button>
          </div>
        </div>
      )}
      {e.file && <span className="ue:truncate ue:font-mono ue:text-caption ue:text-subtle">{e.file}</span>}
    </section>
  )
}

registerPayloadView({ key: 'explore', View: ExploreView })
