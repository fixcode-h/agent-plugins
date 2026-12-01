import { t } from '../../../host.ts'
import type { FailCategory } from '../../../../shared/gt-run/fix.ts'

/** 失败类别的说法（GameTest 2.13.0 的 payload.triage.category，名字和 C++ 登记的一致）；认不出的原样显示 */
const LABEL: Record<FailCategory, () => string> = {
  env: () => t('环境'),
  crash: () => t('崩溃'),
  script: () => t('脚本写错'),
  locate: () => t('找不到对象'),
  // GameTest 2.15.0：要等的状态出现过，只是在等待没看着的时候（该用事件录像带）
  missed_transient: () => t('一闪而过没看到'),
  value: () => t('值不对'),
  timeout: () => t('超时'),
}

export const failCategoryLabel = (c?: string) => (c && c in LABEL ? LABEL[c as FailCategory]() : (c ?? ''))
