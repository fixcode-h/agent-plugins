import { Check, Image as ImageIcon } from 'lucide-react'
import { useState } from 'react'
import type { GtStep } from '../../../../shared/gt-script/index.ts'
import { h, t } from '../../../host.ts'
import { stepTitle } from '../gt-step-title.ts'
import { useEditCtx } from '../gt-edit/ctx.ts'
import { FieldForm } from '../gt-blocks/fields/FieldForm.tsx'
import type { FieldDef } from '../gt-blocks/fields/registry.ts'
import { Row } from '../gt-blocks/parts.tsx'
import { registerBlockUi } from '../gt-blocks/registry.ts'
import { registerPayloadView, type PayloadViewProps } from '../gt-debug/payload-views.ts'
import { BaselineHistory, useAcceptBaseline, useBaselineInfo } from './shot-baseline.tsx'
import { IgnoreList } from './shot-ignore.tsx'
import { fileUrl, pct, ShotTriplet } from './shot-parts.tsx'

/**
 * 比图节点（GameTest 2.13.0 `shot.match`，设计稿 M2、效果图 4 左边）：比哪里、基线名、容差、不比的区域；
 * 下面是上次运行的「基线 / 这次 / 差异」三张图、「设为基线」，和基线的最近几次结果（可以把某次接受为新基线）。
 * 基线存本机 Saved/GameTest/baselines/，不进版本管理（用户 2026-11-30 定）
 */
const DEFAULT_TOL = 0.02

const FIELDS: FieldDef[] = [
  { k: 'target', label: () => t('比哪里'), kind: 'target', hint: () => t('不填比整个游戏画面') },
  {
    k: 'baseline',
    label: () => t('基线名'),
    kind: 'mono',
    placeholder: () => t('不填用步骤 id'),
    hint: () => t('同名基线按分辨率和语言各存一份'),
  },
  {
    k: 'waitMs',
    label: () => t('最多等'),
    kind: 'number',
    unit: () => t('毫秒'),
    placeholder: () => '1000',
    hint: () => t('界面还在播动画时反复截，对上就过'),
  },
]

const num = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : d)
const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined)

/** 容差按百分比填（文件里存 0–1 的小数，和协议一致） */
function ToleranceField({ step, onChange }: { step: GtStep; onChange: (s: GtStep) => void }) {
  const { ui } = h()
  const cur = num(step.tolerance, DEFAULT_TOL) * 100
  const [text, setText] = useState(step.tolerance === undefined ? '' : String(+cur.toFixed(2)))
  return (
    <div className="ue:flex ue:items-center ue:gap-2">
      <ui.Input
        size="sm"
        className="ue:w-20 ue:font-mono"
        inputMode="decimal"
        placeholder={String(DEFAULT_TOL * 100)}
        value={text}
        aria-label={t('容差')}
        onChange={(e: { target: { value: string } }) => {
          setText(e.target.value)
          const s = e.target.value.trim()
          const n = Number(s)
          const next = { ...step }
          if (!s) delete next.tolerance
          else if (Number.isFinite(n) && n >= 0 && n <= 100) next.tolerance = +(n / 100).toFixed(4)
          else return
          onChange(next)
        }}
      />
      <span className="ue:text-footnote ue:text-subtle">{t('% 的块不一样就算失败')}</span>
    </div>
  )
}

/** 上次运行的结果：三张图 + 一句结论（检查器和报告行共用，报告行用紧凑版） */
function ShotMatchView({ project, payload, ok: okProp, compact, rev = 0 }: PayloadViewProps & { rev?: number }) {
  const { cn } = h()
  const ratio = payload.ratio
  const tol = num(payload.tolerance, DEFAULT_TOL)
  // 「这一步」单跑的结果有 ok，个别地方不传时按差异和容差算
  const ok = okProp ?? (typeof ratio === 'number' && ratio <= tol)
  const created = payload.created === true || payload.updated === true
  const regions = Array.isArray(payload.regions) ? payload.regions.length : 0
  const base = str(payload.baselineCopy) ?? str(payload.baseline)
  const line = created
    ? t('这次存成了基线（不算失败），下次开始比')
    : ok
      ? t('和基线一致：差异 {p}，容差 {t}', { p: pct(ratio), t: pct(tol) })
      : typeof ratio === 'number'
        ? t('差异 {p} > 容差 {t}', { p: pct(ratio), t: pct(tol) })
        : String(payload.result ?? t('没比成'))
  return (
    <div className="ue:flex ue:min-w-0 ue:flex-col ue:gap-1.5">
      {/* 报告行里失败的原因上面已经有一行（这一步的 message），不再重复 */}
      {!(compact && !ok && !created) && (
        <span
          className={cn(
            'ue:text-caption',
            !ok && !created ? 'ue:text-danger' : created ? 'ue:text-warning' : 'ue:text-subtle',
          )}
        >
          {line}
        </span>
      )}
      <ShotTriplet
        size={compact ? 'sm' : 'md'}
        images={[
          { label: t('基线'), src: base && fileUrl(project, base, rev) },
          {
            label: t('这次'),
            src: str(payload.current) && fileUrl(project, str(payload.current)!),
            note: regions ? t('{n} 处不同', { n: regions }) : undefined,
            danger: !ok,
          },
          {
            label: t('差异'),
            src: str(payload.diff) && fileUrl(project, str(payload.diff)!),
            note: str(payload.diff) ? undefined : t('没有差异'),
          },
        ]}
      />
      {Array.isArray(payload.ignoreMissing) && payload.ignoreMissing.length > 0 && (
        <span className="ue:text-caption ue:text-warning">
          {t('这些不比的区域这次没找到：{l}', { l: payload.ignoreMissing.map(String).join('、') })}
        </span>
      )}
    </div>
  )
}

function ShotMatchInspector({ step, onChange }: { step: GtStep; onChange: (s: GtStep) => void }) {
  const { ui } = h()
  const ctx = useEditCtx()
  const id = typeof step.id === 'string' ? step.id : undefined
  const last = id ? ctx.lastResult?.(id) : undefined
  const payload = last?.action === 'shot.match' ? last.payload : undefined
  const baseline = str(payload?.baseline)
  const [rev, setRev] = useState(0)
  const info = useBaselineInfo(ctx.project, baseline, rev)
  const { busy, accept } = useAcceptBaseline(ctx.project, () => setRev((x) => x + 1))
  const current = str(payload?.current)
  const ok = last?.status === 'succeeded'
  return (
    <div className="ue:flex ue:flex-col ue:gap-2.5">
      <FieldForm defs={FIELDS} step={step} onChange={onChange} handled={['tolerance', 'ignore', 'update']} />
      <Row label={t('容差')}>
        <ToleranceField step={step} onChange={onChange} />
      </Row>
      <Row label={t('不比的区域')} hint={t('倒计时、头像这类每次都变的地方')}>
        <IgnoreList step={step} onChange={onChange} />
      </Row>
      {payload ? (
        <div className="ue:flex ue:flex-col ue:gap-2 ue:pt-1">
          <div className="ue:flex ue:items-center ue:gap-2">
            <span className="ue:text-caption ue:text-subtle">{t('上次运行')}</span>
            {baseline && (
              <code className="ue:min-w-0 ue:truncate ue:font-mono ue:text-caption ue:text-muted" title={baseline}>
                {baseline.split('/').pop()}
              </code>
            )}
            {baseline && current && !ok && (
              <ui.Button
                size="sm"
                variant="secondary"
                className="ue:ml-auto ue:shrink-0"
                disabled={!!busy}
                onClick={() => accept(baseline, current)}
              >
                <Check className="ue:h-3.5 ue:w-3.5" />
                {t('设为基线')}
              </ui.Button>
            )}
          </div>
          <ShotMatchView project={ctx.project} payload={payload} ok={ok} rev={rev} />
          {baseline && (
            <>
              <span className="ue:pt-1 ue:text-caption ue:text-subtle">{t('最近几次')}</span>
              <BaselineHistory
                log={info.data?.log ?? []}
                tolerance={num(step.tolerance, DEFAULT_TOL)}
                baseline={baseline}
                busy={busy}
                onAccept={accept}
                shown={current}
              />
            </>
          )}
        </div>
      ) : (
        <p className="ue:text-caption ue:text-subtle">
          {t(
            '还没跑过：第一次跑把画面存成基线（记警告，不算失败），之后每次和它比。基线存在本机 Saved/GameTest/baselines/，不进版本管理。',
          )}
        </p>
      )}
    </div>
  )
}

registerPayloadView({ key: 'baselineName', View: ShotMatchView })

registerBlockUi(
  {
    action: 'shot.match',
    title: () => t('比图'),
    icon: ImageIcon,
    tone: 'accent',
    summary: (s) => stepTitle(s),
    Inspector: ShotMatchInspector,
  },
  [
    {
      id: 'check-shot.match',
      group: () => t('检查'),
      label: () => t('比图'),
      hint: () => t('截画面和基线比，看起来变了就失败'),
      slash: 'shot',
      action: 'shot.match',
      make: () => ({ action: 'shot.match' }),
    },
  ],
)
