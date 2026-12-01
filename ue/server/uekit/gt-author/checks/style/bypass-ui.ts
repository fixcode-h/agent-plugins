import { luaCodeText } from '../../../../../shared/gt-script/lua-code.ts'
import { issue, type Issue } from '../types.ts'
import { inRecorded, type StyleRule } from './ctx.ts'

/**
 * 开始段里用代码直接调界面回调（OnXxxClick、OnPlayerChoose…）：等于跳过了界面，玩家真正要点的按钮没测到，
 * 测试过了、界面坏了也发现不了（碰杯复盘 A2：i5 用代码调 OnPlayerChoose 代替点选项）。
 * 只看开始段（steps）：预备段、收尾段用代码准备数据、清现场是正常写法。只是建议，不挡运行。
 */
const UI_CALLBACK = /\b(On[A-Z]\w*(Click|Clicked|Choose|Chosen|Select|Selected|Press|Pressed|Confirm|Tap)\w*)\s*\(/

function calledCallback(step: Record<string, unknown>) {
  const code = step.action === 'lua' ? luaCodeText(step.code) : undefined
  if (code !== undefined) return UI_CALLBACK.exec(code)?.[1]
  if (step.action === 'obj.call' && typeof step.function === 'string')
    return UI_CALLBACK.exec(`${step.function.split(/[.:]/).at(-1)}(`)?.[1]
  return undefined
}

export const bypassUi: StyleRule = {
  name: 'bypass-ui',
  run({ slots }) {
    const out: Issue[] = []
    for (const [slot, rows] of slots) {
      if (!/^steps(\.|$)/.test(slot)) continue
      for (const r of rows) {
        if (inRecorded(r)) continue
        const fn = calledCallback(r.step)
        if (fn)
          out.push(
            issue(
              r,
              'style_bypass_ui',
              `开始段里用代码调 ${fn}：跳过了界面，玩家实际要点的按钮没测到。改成点界面（对象引用的部件 + 点击）；只是准备数据就挪到预备段`,
              'warning',
            ),
          )
      }
    }
    return out
  },
}
