import { t } from '../../../host.ts'

/** ui.lint 的规则（GameTest 2.13.0，和 C++ 的 IGameTestUiLintRule 一一对应）；def = 不写 rules 时查不查 */
export const LINT_RULES = () => [
  { id: 'overflow', label: t('文字溢出'), def: true },
  { id: 'lockey', label: t('没翻译的键'), def: true },
  { id: 'offscreen', label: t('超出画面'), def: true },
  { id: 'occluded', label: t('被挡住'), def: true },
  { id: 'overlap', label: t('叠在一起'), def: true },
  { id: 'empty', label: t('空文本'), def: false },
]

export const lintRuleLabel = (id: string) => LINT_RULES().find((r) => r.id === id)?.label ?? id

export const DEFAULT_RULES = () =>
  LINT_RULES()
    .filter((r) => r.def)
    .map((r) => r.id)
