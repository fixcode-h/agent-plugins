import { t } from '@shared/i18n'
import { Segmented } from '@/components/ui/segmented'

export type ImageBg = 'alpha' | 'green'

/**
 * 透明图怎么出：直接要透明 PNG（默认），或者画纯绿底再由面板抠掉（用户 2026-12-03 要能切）。
 * 原画面板和图片面板共用这一个开关，存在设计的 imageBg 里
 */
export function ImageBgSwitch({ value, onChange }: { value: ImageBg; onChange: (v: ImageBg) => void }) {
  return (
    <Segmented
      size="sm"
      label={t('透明图的底色：透明是直接出透明 PNG，纯绿底是画绿底再由面板抠掉')}
      value={value}
      onChange={onChange}
      options={[
        { id: 'alpha', label: t('透明') },
        { id: 'green', label: t('纯绿底') },
      ]}
    />
  )
}
