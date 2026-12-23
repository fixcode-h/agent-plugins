import type { GtBatch } from '../../GtBatch.tsx'
import { gameStoppedOf } from '../../gt-batch.ts'

/** 自测要 GameTest 2.13.0 起（gt.run selftest、自带的 @selftest/ 场景） */
export const SELFTEST_MIN = '>=2.13.0'

/**
 * 自测跑完的文字结果：复制给人看、交给 Agent 都用这一份。
 * 发给 Agent 的提示词不翻译；只给事实和去哪看，怎么判断在技能里
 */
export function selfTestText(b: GtBatch, version?: string) {
  const items = b.items ?? []
  const lines = [
    `GameTest ${version ?? ''} 自测：${b.total} 个场景，通过 ${b.passed}，失败 ${b.failed}` +
      ((b.blocked ?? 0) ? `，前置不满足 ${b.blocked}` : '') +
      (gameStoppedOf(b) ? `，游戏被停止 ${gameStoppedOf(b)}` : '') +
      ((b.cancelled ?? 0) ? `，已停止 ${b.cancelled}` : ''),
  ]
  for (const x of items) {
    const mark = x.status === 'passed' ? '✓' : x.status === 'skipped' || x.cancelled ? '-' : '✗'
    const where = x.failedStep ? ` 第 ${x.failedStep} 步` : ''
    lines.push(`${mark} ${x.name || x.scenario}${x.message ? `${where}：${x.message}` : ''}`)
  }
  return lines.join('\n')
}

/** 「让 Agent 看」：自测没全过时，交给「游戏测试」角色判断是 GameTest 本身的问题还是环境问题 */
export function selfTestPrompt(b: GtBatch, version?: string) {
  return [
    '下面是 GameTest 插件自带的自测场景（@selftest/，插件目录 SelfTest/ 下，界面是测试模块里的 GameTestSelfTestScreen）在这个项目里的运行结果。',
    '自测只测 GameTest 自己的能力（点击、输入、弹窗、等待、循环、乱点冒烟），和游戏内容无关。',
    '请用 ue_gametest 看失败场景这次运行的报告（每一步的消息、证据），判断是 GameTest 插件的问题（写清楚哪个动作、什么情况下不对）、',
    '还是这个项目的环境导致的（没编测试模块、PIE 没起来、项目改了输入或焦点……），给出结论和建议。不要改自测场景去迁就。',
    '',
    selfTestText(b, version),
  ].join('\n')
}
