import { Gamepad2 } from 'lucide-react'
import { pieOf, type GtScript } from '../../../../shared/gt-script/index.ts'
import { t } from '../../../host.ts'
import { Badge } from '../../../ui.tsx'

/**
 * 预备段顶上固定的一行「游戏」（GameTest 2.10.0）：跑之前 GameTest 自己确保游戏在跑，脚本里不用写 pie.start。
 * 这一步不在脚本里，所以只显示、不能选和拖；脚本自己开 PIE 或只测编辑器时写明为什么不自动管
 */
export function PieRow({ doc }: { doc: GtScript }) {
  const pie = pieOf(doc)
  const text =
    pie.mode === 'auto'
      ? t('跑之前自动确保游戏在跑：没开就开，代码更新过就重开')
      : pie.mode === 'manual'
        ? pie.explicit
          ? t('脚本设了自己管游戏（pie: manual），不自动开')
          : t('脚本里自己写了开游戏 / 切关卡，不自动开')
        : pie.explicit
          ? t('脚本设了不要游戏（pie: none）')
          : t('只测编辑器，不开游戏')
  return (
    <div
      data-gt-pie-row={pie.mode}
      className="ue:flex ue:h-8 ue:min-w-0 ue:items-center ue:gap-2 ue:px-3 ue:text-footnote ue:text-muted"
      title={t('脚本顶层写 pie: auto / manual / none 可以改；pie.map 指定地图，pie.fresh 定什么时候重开')}
    >
      <Gamepad2 className="ue:h-3.5 ue:w-3.5 ue:shrink-0 ue:text-subtle" />
      <span className="ue:shrink-0 ue:text-fg">{t('游戏')}</span>
      <span className="ue:min-w-0 ue:truncate">{text}</span>
      {pie.map && <span className="ue:min-w-0 ue:truncate ue:font-mono ue:text-subtle">{pie.map}</span>}
      {pie.mode === 'auto' && (
        <span className="ue:ml-auto ue:shrink-0">
          <Badge tone="muted">{t('自动')}</Badge>
        </span>
      )}
    </div>
  )
}
