import { t } from '../../../host.ts'

/** 事件录像带（GameTest 2.15.0）的一句话说法：步骤标题、条件摘要、守护摘要共用，不依赖界面组件 */

const asObj = (v: unknown) =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined

/** name 写成字符串或数组：界面上用顿号隔开 */
export const namesOf = (v: unknown): string[] =>
  Array.isArray(v) ? v.map(String) : typeof v === 'string' && v ? [v] : []

/** 一句话：「phase（@e.data.to == 'Opening'）」；名字不限时写「任意事件」 */
export function eventSummary(v: unknown): string {
  if (typeof v === 'string') return v
  const o = asObj(v)
  if (!o) return '…'
  const names = namesOf(o.name)
  const head = names.length ? names.join(' / ') : t('任意事件')
  const m = o.match
  if (m === undefined || m === '') return head
  return `${head}（${typeof m === 'string' ? m : t('条件组')}）`
}
