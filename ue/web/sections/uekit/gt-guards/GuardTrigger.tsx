import type { CondNode, GtGuard } from '../../../../shared/gt-script/index.ts'
import { h, t } from '../../../host.ts'
import { CondEditor } from '../gt-cond/CondEditor.tsx'
import { eventCheck } from '../gt-cond/checks/event.tsx'

/**
 * 守护什么时候触发：「条件成立」（when，统一条件）或「事件来了」（on，GameTest 2.15.0）。
 * on 写一条事件判断 {event, name, match}：录像带里每条对得上的事件触发一次，守护生效前记下的也算，
 * 所以开杯这种两秒就过去的状态也不会错过（用户 2026-12-01 碰杯测试）
 */
export function GuardTrigger({ guard: g, onChange }: { guard: GtGuard; onChange: (g: GtGuard) => void }) {
  const { ui } = h()
  const isOn = g.on !== undefined
  const switchTo = (on: boolean) => {
    const { when: _w, on: _o, ...rest } = g
    onChange(on ? { ...rest, on: { event: '', name: '' } } : { ...rest, when: { all: [] } })
  }
  const EventEditor = eventCheck.Editor
  return (
    <div className="ue:flex ue:flex-col ue:gap-1.5">
      <div className="ue:flex ue:items-center ue:gap-2">
        <span className="ue:text-footnote ue:text-subtle">{t('什么时候做')}</span>
        <ui.Segmented
          size="sm"
          label={t('什么时候做')}
          value={isOn ? 'on' : 'when'}
          onChange={(v: string) => switchTo(v === 'on')}
          options={[
            { id: 'when', label: t('条件成立') },
            { id: 'on', label: t('事件来了') },
          ]}
        />
      </div>
      {isOn ? (
        <>
          <EventEditor value={(g.on ?? {}) as CondNode} onChange={(c) => onChange({ ...g, on: c })} />
          <p className="ue:text-caption ue:text-subtle">
            {t('前面要有「开始录事件」。每条事件只触发一次，默认不限次数、不等间隔。')}
          </p>
        </>
      ) : (
        <CondEditor value={g.when} onChange={(c) => onChange({ ...g, when: c })} />
      )}
    </div>
  )
}

/** 卡片收起时的「当 … 」：事件守护写「clink 来了 phase（…）」 */
export const triggerSummary = (g: GtGuard, condSummary: (c: unknown) => string) =>
  g.on !== undefined ? eventCheck.summary(g.on as CondNode) : g.when === undefined ? '…' : condSummary(g.when)
