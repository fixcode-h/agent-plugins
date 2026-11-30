import { ScanSearch } from 'lucide-react'
import { ChipGroup } from '@panel/web/src/components/ui/chip-group'
import type { GtStep } from '../../../../shared/gt-script/index.ts'
import { h, t } from '../../../host.ts'
import { stepTitle } from '../gt-step-title.ts'
import { useEditCtx } from '../gt-edit/ctx.ts'
import { FieldForm } from '../gt-blocks/fields/FieldForm.tsx'
import type { FieldDef } from '../gt-blocks/fields/registry.ts'
import { Row } from '../gt-blocks/parts.tsx'
import { registerBlockUi } from '../gt-blocks/registry.ts'
import { registerPayloadView, type PayloadViewProps } from '../gt-debug/payload-views.ts'
import { DEFAULT_RULES, LINT_RULES, lintRuleLabel } from './ui-lint-rules.ts'

/**
 * 界面规范检查节点（GameTest 2.13.0 `ui.lint`，设计稿 T5）：查哪个界面、查哪几条规则、跳过哪些控件、允许几处；
 * 下面列上次查出的问题。运行设置里也能打开「每个界面出现时检查一次」（GtSettings）
 */
const FIELDS: FieldDef[] = [
  { k: 'target', label: () => t('查哪个界面'), kind: 'target', hint: () => t('不填查整个画面') },
  {
    k: 'allow',
    label: () => t('允许几处'),
    kind: 'number',
    placeholder: () => '0',
    hint: () => t('问题数超过它这一步才失败'),
  },
]

const list = (v: unknown) => (Array.isArray(v) ? v.map(String) : [])

function IgnoreText({ step, onChange }: { step: GtStep; onChange: (s: GtStep) => void }) {
  const { ui } = h()
  return (
    <ui.Input
      size="sm"
      className="ue:w-full ue:font-mono"
      placeholder={t('控件名、路径或界面类名里的字，逗号隔开')}
      defaultValue={list(step.ignore).join(', ')}
      onChange={(e: { target: { value: string } }) => {
        const v = e.target.value
          .split(/[,，]/)
          .map((s) => s.trim())
          .filter(Boolean)
        const next = { ...step }
        if (v.length) next.ignore = v
        else delete next.ignore
        onChange(next)
      }}
    />
  )
}

/** 问题列表：规则小签 + 界面 · 控件 + 说明（报告行和检查器共用，报告行只列前 3 条） */
function UiLintView({ payload, compact }: PayloadViewProps) {
  const issues = Array.isArray(payload.issues) ? (payload.issues as Record<string, unknown>[]) : []
  const total = typeof payload.total === 'number' ? payload.total : issues.length
  const shown = compact ? issues.slice(0, 3) : issues
  if (!total)
    return (
      <span className="ue:text-caption ue:text-success">
        {t('没有问题（看了 {n} 个控件）', { n: String(payload.checked ?? 0) })}
      </span>
    )
  return (
    <div className="ue:flex ue:min-w-0 ue:flex-col ue:gap-1">
      {shown.map((x, i) => (
        <div
          key={i}
          className="ue:flex ue:min-w-0 ue:flex-wrap ue:items-baseline ue:gap-x-1.5 ue:gap-y-0.5 ue:text-caption"
        >
          <span className="ue:shrink-0 ue:rounded-md ue:bg-warning/12 ue:px-1.5 ue:py-px ue:text-warning">
            {lintRuleLabel(String(x.rule))}
          </span>
          <span className="ue:min-w-0 ue:truncate ue:text-muted" title={String(x.path ?? x.widget ?? '')}>
            {[x.screen, x.widget].filter(Boolean).map(String).join(' · ')}
          </span>
          {compact && (
            <span className="ue:min-w-0 ue:flex-1 ue:truncate ue:text-subtle" title={String(x.message ?? '')}>
              {String(x.message ?? '')}
            </span>
          )}
          {!compact && (
            <span className="ue:basis-full ue:pl-1 ue:break-words ue:text-subtle">{String(x.message ?? '')}</span>
          )}
        </div>
      ))}
      {total > shown.length && (
        <span className="ue:text-caption ue:text-subtle">
          {t('共 {n} 处', { n: total })}
          {typeof payload.file === 'string' ? ' · ' + t('全部在 {f}', { f: payload.file.split('/').pop() ?? '' }) : ''}
        </span>
      )}
    </div>
  )
}

function UiLintInspector({ step, onChange }: { step: GtStep; onChange: (s: GtStep) => void }) {
  const ctx = useEditCtx()
  const id = typeof step.id === 'string' ? step.id : undefined
  const last = id ? ctx.lastResult?.(id) : undefined
  const rules = list(step.rules)
  return (
    <div className="ue:flex ue:flex-col ue:gap-2.5">
      <FieldForm defs={FIELDS.slice(0, 1)} step={step} onChange={onChange} handled={['rules', 'ignore', 'allow']} />
      <Row label={t('查哪些')}>
        <ChipGroup
          multiple
          size="sm"
          label={t('查哪些')}
          options={LINT_RULES().map((r) => ({ id: r.id, label: r.label }))}
          value={rules.length ? rules : DEFAULT_RULES()}
          onChange={(v: string[]) => {
            const next = { ...step }
            // 和默认一样就不写，以后加了新的默认规则也能跟上
            const same = v.length === DEFAULT_RULES().length && DEFAULT_RULES().every((r) => v.includes(r))
            if (!v.length || same) delete next.rules
            else next.rules = v
            onChange(next)
          }}
        />
      </Row>
      <Row label={t('跳过')}>
        <IgnoreText step={step} onChange={onChange} />
      </Row>
      <FieldForm defs={FIELDS.slice(1)} step={step} onChange={onChange} handled={['target', 'rules', 'ignore']} />
      {last?.action === 'ui.lint' && last.payload ? (
        <div className="ue:flex ue:flex-col ue:gap-1 ue:pt-1">
          <span className="ue:text-caption ue:text-subtle">{t('上次运行')}</span>
          <UiLintView project={ctx.project} payload={last.payload} ok={last.status === 'succeeded'} />
        </div>
      ) : (
        <p className="ue:text-caption ue:text-subtle">{t('查屏上看得见的文字、按钮和图片；看不见的不查。')}</p>
      )}
    </div>
  )
}

registerPayloadView({ key: 'rules', View: UiLintView })

registerBlockUi(
  {
    action: 'ui.lint',
    title: () => t('界面规范检查'),
    icon: ScanSearch,
    tone: 'warning',
    summary: (s) => stepTitle(s),
    Inspector: UiLintInspector,
  },
  [
    {
      id: 'check-ui.lint',
      group: () => t('检查'),
      label: () => t('界面规范检查'),
      hint: () => t('文字溢出、没翻译、超出画面、被挡住、叠在一起'),
      slash: 'lint',
      action: 'ui.lint',
      make: () => ({ action: 'ui.lint' }),
    },
  ],
)
