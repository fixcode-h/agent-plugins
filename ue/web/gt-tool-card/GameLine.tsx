import { Gamepad2 } from 'lucide-react'
import { useEffect, useState } from 'react'
import { h, t } from '../host.ts'
import type { GtGameNow } from '../sections/uekit/gt-run/types.ts'

/**
 * 对话卡片头下面那行「游戏：TourTest · 运行 3 分 · 代码最新」（碰杯复盘 O3）：跑着的时候一眼看出游戏在不在、
 * 是不是最新代码。数据跟着 gt.job 的推送来，PIE 被停时 UE 推一次作业（结论 aborted），这行跟着变灰
 */
const short = (map?: string) => (map ? (map.split('/').at(-1) ?? map).split('.')[0] : '')

function since(startedAtUtc?: string, now = Date.now()) {
  const at = startedAtUtc ? Date.parse(startedAtUtc) : NaN
  if (!Number.isFinite(at)) return ''
  const min = Math.max(0, Math.floor((now - at) / 60000))
  return min < 1 ? t('刚开') : min < 60 ? t('运行 {n} 分', { n: min }) : t('运行 {n} 小时', { n: Math.floor(min / 60) })
}

export function GameLine({ game }: { game?: GtGameNow }) {
  const { cn } = h()
  // 「运行 N 分」每分钟走一下：只在这行显示着时计时
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    if (!game?.running) return
    const id = setInterval(() => setNow(Date.now()), 60000)
    return () => clearInterval(id)
  }, [game?.running])
  if (!game) return null
  const parts = game.running
    ? [
        short(game.map) || t('当前关卡'),
        since(game.startedAtUtc, now),
        game.stale ? t('代码比游戏新：{why}', { why: game.staleReason ?? '' }) : t('代码最新'),
      ].filter(Boolean)
    : [t('没在跑')]
  return (
    <p
      data-gt-game={game.running ? (game.stale ? 'stale' : 'on') : 'off'}
      className={cn(
        'ue:flex ue:min-w-0 ue:items-center ue:gap-1.5 ue:px-2.5 ue:pb-1.5 ue:text-caption',
        game.running ? 'ue:text-subtle' : 'ue:text-muted ue:opacity-60',
      )}
    >
      <Gamepad2 className="ue:h-3 ue:w-3 ue:shrink-0" />
      <span className="ue:min-w-0 ue:truncate">{t('游戏：{what}', { what: parts.join(' · ') })}</span>
    </p>
  )
}
