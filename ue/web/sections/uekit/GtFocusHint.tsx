import { MonitorUp } from 'lucide-react'
import { useState } from 'react'
import { local } from '@panel/web/src/lib/prefs/index'
import { h, t } from '../../host.ts'

/** 「不再提示」记在本机（ue.gt. 前缀归「GameTest 编辑器的视图……」那一族，设置里能一起清掉） */
const OFF_KEY = 'ue.gt.focusHint.off'

/**
 * 跑测试时顶上常驻一行（碰杯复盘 O12）：编辑器切到后台时引擎降速、有的项目在应用失活时直接退出玩法，
 * 那次 run 白跑还会被当成脚本问题（碰杯第 1 遍 5 次失败都是失焦）。报告里已经记了失焦发生在哪一步，这里是事前提醒；
 * 只在跑着时出现，「不再提示」后本机不再显示
 */
export function GtFocusHint({ running }: { running: boolean }) {
  const { ui } = h()
  const [off, setOff] = useState(() => local.get(OFF_KEY) === '1')
  if (!running || off) return null
  return (
    <div
      data-gt-focus-hint
      className="ue:flex ue:shrink-0 ue:items-center ue:gap-2 ue:border-b ue:border-line ue:bg-warning/7 ue:px-4 ue:py-1.5 ue:text-footnote"
    >
      <MonitorUp className="ue:h-3.5 ue:w-3.5 ue:shrink-0 ue:text-warning" />
      <span className="ue:min-w-0 ue:flex-1 ue:truncate ue:text-fg">
        {t('测试运行中：别把编辑器切到后台，切走时游戏会降速、有的玩法会中断')}
      </span>
      <ui.Button
        variant="link"
        tone="muted"
        onClick={() => {
          local.set(OFF_KEY, '1')
          setOff(true)
        }}
      >
        {t('不再提示')}
      </ui.Button>
    </div>
  )
}
