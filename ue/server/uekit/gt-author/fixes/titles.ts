import { walk } from '../../../../shared/gt-script/index.ts'
import type { FixChange, Fixer } from './types.ts'
import { isObj } from './util.ts'

type Obj = Record<string, unknown>
const s = (v: unknown) => (typeof v === 'string' ? v : '')
const short = (v: string, n = 16) => (v.length > n ? `${v.slice(0, n)}…` : v)
const base = (p: string) =>
  p
    .replace(/\\/g, '/')
    .split('/')
    .pop()
    ?.replace(/\.json$/i, '') ?? p

/** 对象 / 部件的叫法：部件名优先，其次对象名、类名 */
function who(v: unknown): string {
  if (typeof v === 'string') return v.replace(/^\$/, '')
  if (!isObj(v)) return ''
  if (typeof v.part === 'string') return v.part
  if (v.obj !== undefined) return who(v.obj)
  return s(v.class)
}

/**
 * 按动作起个 title 草稿：只用步骤里现成的字（部件名、按键、函数名、脚本名），不编含义。
 * 所以每条都标 review：意思要 Agent 按测的东西改成人话（「领取第一天奖励」比「点 BtnClaim」好）
 */
const TITLE: Record<string, (o: Obj) => string> = {
  click: (o) => `点 ${who(o.target) || '控件'}`,
  type: (o) => `在 ${who(o.target) || '输入框'} 输入`,
  set: (o) => (o.var ? `设置 $${s(o.var)}` : `设置 ${who(o.target) || '控件'}`),
  key: (o) => `按 ${s(o.key) || '按键'}`,
  wait: (o) => (o.until === 'seconds' ? `等 ${String(o.seconds ?? '')} 秒` : '等条件成立'),
  assert: () => '检查结果',
  call: (o) => `执行 ${base(s(o.script)) || '子脚本'}`,
  'gm.run': (o) => `执行 GM ${s((o.gm as Obj | undefined)?.name) || ''}`.trim(),
  'obj.call': (o) => `调 ${s(o.function) || '函数'}`,
  'obj.find': (o) => `找 ${who(o.obj) || '对象'}`,
  'obj.wait': (o) => `等 ${who(o.obj) || '对象'}`,
  'obj.close': (o) => `关掉 ${who(o.obj) || '界面'}`,
  'obj.do': () => '对象调用',
  api: (o) => `调 ${s(o.api) || '接口'}`,
  luafn: (o) => `调 ${s(o.fn) || '函数'}`,
  lua: () => '执行 Lua',
  move: () => '移动角色',
  'events.watch': (o) => `开始录事件 ${s(o.as)}`.trim(),
  'events.wait': (o) =>
    `等 ${Array.isArray(o.name) ? (o.name as unknown[]).map(String).join('/') : s(o.name) || (o.seq ? '一串事件' : '事件')}`,
  'events.expect': (o) => `检查 ${s(o.watch) || '录像带'} 里的事件`,
  screenshot: () => '截图',
  group: () => '一组步骤',
  if: () => '按条件分支',
  loop: () => '循环',
}

/**
 * 没写 title：notes 检查把没写的合成一条警告（不带路径），这里自己走一遍全部步骤补上草稿。
 * 只补 title 不补 note：note 要写「为什么」，机器起不出来
 */
export const titles: Fixer = {
  name: 'titles',
  codes: ['no_title'],
  fix({ doc }) {
    const out: FixChange[] = []
    walk(doc, (e) => {
      const step = e.step as Obj
      if (typeof step.title === 'string' && step.title.trim()) return
      const make = TITLE[s(step.action)]
      const title = short(make ? make(step) : s(step.action))
      if (!title) return
      step.title = title
      out.push({
        ...(typeof step.id === 'string' ? { id: step.id } : {}),
        path: `${e.path.join('.')}.title`,
        code: 'no_title',
        to: title,
      })
    })
    if (out.length) out[0].review = '这些 title 是按动作起的草稿，按这一步测的意思改成人话（例「领取第一天奖励」）'
    return out
  },
}
