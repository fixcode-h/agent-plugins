import { h, t } from '../../host.ts'
import { OUTCOME_BG, outcomeOfMark } from './gt-run/outcome.tsx'

/**
 * 一个场景最近几次运行的历史条（GameTest 1.2 的 gt.history）：一格一次，绿通过、红失败、琥珀色前置不满足、浅琥珀游戏被停止（GameTest 2.10.0），最新在最右；
 * 没跑满 10 次的空格留浅底，长度固定，列表里一列对齐。marks 是 UE 给的串，最新在前（p 通过、f 失败、b 前置不满足、a 游戏被停止）
 */
export function GtHistoryBar({ marks, keep = 10 }: { marks?: string; keep?: number }) {
  const { cn } = h()
  const runs = (marks ?? '').slice(0, keep).split('').reverse()
  const passed = runs.filter((m) => m === 'p').length
  const failed = runs.filter((m) => m === 'f').length
  const cells = [...Array<string>(keep - runs.length).fill(''), ...runs]
  return (
    <span
      className="ue:inline-flex ue:h-2.5 ue:shrink-0 ue:items-stretch ue:gap-px"
      title={
        runs.length
          ? t('最近 {n} 次：通过 {p}，失败 {f}，没跑成 {o}（最新在右）', {
              n: runs.length,
              p: passed,
              f: failed,
              o: runs.length - passed - failed,
            })
          : t('还没有运行记录')
      }
    >
      {cells.map((m, i) => (
        <span key={i} className={cn('ue:w-[3px] ue:rounded-[1px]', OUTCOME_BG[outcomeOfMark(m)!] ?? 'ue:bg-sel')} />
      ))}
    </span>
  )
}
