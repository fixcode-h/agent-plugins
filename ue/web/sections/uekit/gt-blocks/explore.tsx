import { Shuffle } from 'lucide-react'
import { t } from '../../../host.ts'
import { stepTitle } from '../gt-step-title.ts'
import { registerActionTitles, registerFields, type FieldDef } from './fields/registry.ts'
import { LeafInspector } from './leaf.tsx'
import { registerBlockUi } from './registry.ts'

/**
 * 乱点冒烟（GameTest 动作 explore，UEKit docs/game-test.md「乱点冒烟」）：在一个界面里随机点能点的控件，
 * 盯报错、卡顿、返回键退不出，出问题给复现步骤。检查器按字段表出（leaf.tsx），结果在 gt-debug/explore/
 */
const f = (k: string, label: () => string, kind: FieldDef['kind'], more: Partial<FieldDef> = {}): FieldDef => ({
  k,
  label,
  kind,
  ...more,
})

registerFields('explore', [
  f('in', () => t('在哪个界面'), 'target', { hint: () => t('不填就是整个画面上加进视口的界面') }),
  f('clicks', () => t('点几下'), 'number', {
    placeholder: () => t('默认 30'),
    hint: () => t('0 = 不按次数，只按时间停'),
  }),
  f('seconds', () => t('最长'), 'number', {
    unit: () => t('秒'),
    placeholder: () => t('默认 60'),
    hint: () => t('0 = 不按时间，只按次数停；断点暂停的时间不算'),
  }),
  f('deny', () => t('不点含这些字的'), 'words', {
    placeholder: () => t('例如 分享、邮件，顿号隔开'),
    hint: () => t('控件名、文字、所在界面类名含其中任一字样的不点；默认已经不点购买、支付、充值、删除、退出、注销'),
  }),
  f('defaultDeny', () => t('默认黑名单'), 'tri', {
    hint: () => t('选「否」才会去掉默认的购买、删除、退出……；不管 = 带上'),
  }),
  f('backKey', () => t('返回键'), 'key', {
    placeholder: () => t('默认 Escape'),
    hint: () => t('点深了按它往回走；PIE 里没人接住的 Esc 会停掉 PIE，游戏的返回不是 Esc 时改这里'),
  }),
  f('depth', () => t('点几层就往回走'), 'number', { placeholder: () => t('默认 6') }),
  f('intervalMs', () => t('两下间隔'), 'number', { unit: () => t('毫秒'), placeholder: () => t('默认 300') }),
  f('seed', () => t('随机种子'), 'number', {
    placeholder: () => t('不填每次不同'),
    hint: () => t('种子和界面都一样时点的顺序一样，结果里总会写这次用的种子'),
  }),
  f('ignoreErrors', () => t('不算问题的报错'), 'words', { placeholder: () => t('报错里含这些字的不算') }),
  f('hitchMs', () => t('卡顿算多久'), 'number', { unit: () => t('毫秒'), placeholder: () => t('默认 2000') }),
  f('stopOnProblem', () => t('发现问题就停'), 'tri', { hint: () => t('不管 = 停') }),
  f('failOnProblem', () => t('有问题这步算失败'), 'tri', { hint: () => t('不管 = 算失败；选否时问题只在结果里') }),
  f('saveAs', () => t('结果存到变量'), 'mono', { placeholder: () => t('变量名，之后写 $名字.problems') }),
])

registerActionTitles({ explore: () => t('乱点冒烟') })

registerBlockUi(
  {
    action: 'explore',
    title: () => t('乱点冒烟'),
    icon: Shuffle,
    tone: 'warning',
    summary: (s) => stepTitle(s),
    Inspector: LeafInspector,
  },
  [
    {
      id: 'observe-explore',
      group: () => t('观察 / 证据'),
      label: () => t('乱点冒烟'),
      hint: () => t('在界面里随机点一阵，盯报错、卡顿、返回键退不出，出问题给复现步骤'),
      slash: 'explore',
      action: 'explore',
      make: () => ({ action: 'explore', clicks: 30 }),
    },
  ],
)
