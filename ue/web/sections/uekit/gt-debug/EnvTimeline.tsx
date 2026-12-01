import { Activity, ChevronDown, ChevronRight } from 'lucide-react'
import { useState } from 'react'
import { h, t } from '../../../host.ts'
import type { GtEnvEvent } from '../gt-run/types.ts'

/**
 * 报告里的「环境事件」时间线（GameTest 2.10.0，碰杯复盘 O4）：游戏开停、编辑器失焦 / 回焦、跑着时编译 Lua / 导表，
 * 按这次运行开始后的时间排，带上当时在跑哪一步。失败时先扫一眼它，就知道是不是环境的问题（碰杯那次 5 次失败是失焦）。
 * 默认收成一行（全面审视 U6：以前有失焦就整段展开，把步骤挤到下面）；有会影响结果的事件时标题标黄、写出有几条
 */
const KIND: Record<string, () => string> = {
  pieStarted: () => t('游戏开始'),
  pieEnded: () => t('游戏结束'),
  focusLost: () => t('编辑器切到后台'),
  focusBack: () => t('编辑器回到前台'),
  focusPulled: () => t('拉回前台'),
  aborted: () => t('测试中止'),
  artifacts: () => t('代码有更新'),
  codeStale: () => t('源码比游戏在跑的新'),
}

/** 会让结果不可信的事件：有它们时默认展开 */
const SERIOUS = new Set(['focusLost', 'aborted', 'artifacts', 'codeStale'])

const clock = (atMs?: number) => {
  const s = Math.max(0, Math.round((atMs ?? 0) / 1000))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

/** 一条事件：时间、什么事、在哪一步 */
function EnvItem({ e, stepName }: { e: GtEnvEvent; stepName?: (path: string) => string }) {
  const { cn } = h()
  return (
    <>
      <span className="ue:shrink-0 ue:font-mono ue:text-subtle">{clock(e.atMs)}</span>
      <span className={cn('ue:shrink-0', SERIOUS.has(e.kind) ? 'ue:text-warning' : 'ue:text-fg')}>
        {KIND[e.kind]?.() ?? e.kind}
      </span>
      <span className="ue:min-w-0 ue:truncate ue:text-subtle" title={[e.step, e.note].filter(Boolean).join(' · ')}>
        {[e.step && t('在「{step}」', { step: stepName?.(e.step) ?? e.step }), e.note].filter(Boolean).join(' · ')}
      </span>
    </>
  )
}

/**
 * stepName：步骤路径换成报告里的步骤标题（没有就原样显示路径），用户认得「点交互按钮」认不得「steps.0」。
 * 用户 2026-11-30：只有一两条、又都不影响结果时直接写成一行（以前收成灰字「环境事件 1 条」，看不出能点开）；
 * 多了才收起，标题带折叠箭头
 */
export function EnvTimeline({ events, stepName }: { events: GtEnvEvent[]; stepName?: (path: string) => string }) {
  const { cn } = h()
  const serious = events.some((e) => SERIOUS.has(e.kind))
  const [open, setOpen] = useState(false)
  const nSerious = events.filter((e) => SERIOUS.has(e.kind)).length
  if (!events.length) return null
  if (!serious && events.length <= 2)
    return (
      <div
        data-gt-env={events.length}
        className="ue:flex ue:min-w-0 ue:flex-1 ue:items-center ue:gap-2 ue:text-caption"
      >
        <Activity className="ue:h-3 ue:w-3 ue:shrink-0 ue:text-subtle" />
        <span className="ue:shrink-0 ue:text-subtle">{t('环境')}</span>
        {events.map((e, i) => (
          <span key={i} className="ue:flex ue:min-w-0 ue:items-center ue:gap-2">
            {i > 0 && <span className="ue:text-subtle">·</span>}
            <EnvItem e={e} stepName={stepName} />
          </span>
        ))}
      </div>
    )
  const Chev = open ? ChevronDown : ChevronRight
  return (
    <div data-gt-env={events.length} className="ue:min-w-0 ue:flex-1 ue:text-caption">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className={cn(
          'ue:flex ue:max-w-full ue:items-center ue:gap-1 ue:whitespace-nowrap ue:hover:text-fg',
          serious ? 'ue:text-warning' : 'ue:text-subtle',
        )}
      >
        <Chev className="ue:h-3 ue:w-3 ue:shrink-0" />
        <Activity className="ue:h-3 ue:w-3 ue:shrink-0" />
        <span className="ue:shrink-0">{t('环境事件 {n} 条', { n: events.length })}</span>
        {nSerious > 0 && <span className="ue:truncate">{t('（{k} 条可能影响结果）', { k: nSerious })}</span>}
      </button>
      {open && (
        <ol className="ue:mt-1 ue:ml-1.5 ue:flex ue:flex-col ue:gap-0.5 ue:border-l ue:border-line ue:pl-3">
          {events.map((e, i) => (
            <li key={i} className="ue:flex ue:min-w-0 ue:gap-2">
              <EnvItem e={e} stepName={stepName} />
            </li>
          ))}
        </ol>
      )}
    </div>
  )
}
