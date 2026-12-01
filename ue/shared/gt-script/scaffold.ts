import type { GtScript, GtStep } from './types.ts'

/**
 * 三段骨架（设计稿 A4，ue_gametest action=edit 的 op: scaffold）：Agent 给一句目标，按三段生成场景：
 * 预备段接公共库里「进地图并等就绪」这类脚本 + 一个空的前置检测块，开始段留一个待填的操作和一个待填的检查，
 * 结束段接公共库里「关界面 / 回主界面」这类脚本。每步带 title 和 note，Agent 只填中间。
 * 纯函数：公共库由调用方读好传进来（服务端 readLibrary，编辑页以后也能用同一份）。
 */
export interface ScaffoldLib {
  /** call 的 script（相对场景根，不带 .json） */
  script: string
  title?: string
  name?: string
  note?: string
  params?: Record<string, { default?: unknown; note?: string }>
}

export interface ScaffoldInput {
  /** 一句话：玩家做了什么之后应该看到什么 */
  goal: string
  /** 预备段要 call 的公共库脚本；不给按名字从库里挑「进地图 / 就绪 / 登录」 */
  setup?: string[]
  /** 结束段要 call 的；不给按名字挑「关界面 / 回主界面 / 退出」 */
  teardown?: string[]
  tags?: string[]
  /** 这份脚本覆盖的代码 / 配置（相对项目根的路径通配）：改到它们时面板提示跑这份脚本 */
  covers?: string[]
}

/** 按名字认库里的脚本：认不准就不接，骨架里留一个待填的 mark 说清楚缺什么 */
const SETUP_HINT = /进(入)?地图|进图|加载|就绪|登录|开局|准备环境|enter|login|ready|load/i
const TEARDOWN_HINT = /关(闭)?界面|关弹窗|回主界面|回大厅|返回主|退出|收尾|close|back|exit|cleanup/i

const label = (x: ScaffoldLib) => `${x.script} ${x.title ?? ''} ${x.name ?? ''}`

function pick(lib: ScaffoldLib[], given: string[] | undefined, hint: RegExp): ScaffoldLib[] {
  if (given?.length) {
    const norm = (s: string) => s.replace(/\\/g, '/').replace(/\.json$/i, '')
    return given.map((g) => lib.find((x) => x.script === norm(g)) ?? { script: norm(g) })
  }
  const hit = lib.find((x) => hint.test(label(x)))
  return hit ? [hit] : []
}

/** 公共库脚本 → call 一步（参数用 with 传）：没有默认值的参数不替 Agent 编值，写进 note 让它填 */
function callStep(id: string, x: ScaffoldLib, params: Record<string, { note?: string }>): GtStep {
  // 没有默认值的参数不替 Agent 编值：用 with 接到场景自己的同名参数，场景参数也不给默认值，Agent 填默认值或跑的时候传
  const need = Object.entries(x.params ?? {}).filter(([, p]) => !p || !('default' in p))
  for (const [k, p] of need) if (!params[k]) params[k] = { note: `${p?.note ?? k}（${x.script} 要的，待填默认值）` }
  return {
    id,
    action: 'call',
    title: x.title || x.name || x.script.split('/').pop() || x.script,
    note: x.note || `公共库 ${x.script}`,
    script: x.script,
    ...(need.length ? { with: Object.fromEntries(need.map(([k]) => [k, `$${k}`])) } : {}),
  }
}

const todo = (id: string, title: string, text: string): GtStep => ({ id, action: 'mark', title, note: text, text })

export function scaffoldScript(input: ScaffoldInput, lib: ScaffoldLib[]): GtScript {
  const goal = input.goal.trim()
  const enter = pick(lib, input.setup, SETUP_HINT)
  const leave = pick(lib, input.teardown, TEARDOWN_HINT)
  const params: Record<string, { note?: string }> = {}
  const prep: GtStep[] = enter.length
    ? enter.map((x, i) => callStep(`prep${i + 1}`, x, params))
    : [
        todo(
          'prep1',
          '待填：准备环境',
          '公共库里没认出「进地图并等就绪」这类脚本：写一段进地图、等加载完的步骤，别的测试也会用就提进 common/',
        ),
      ]
  const end: GtStep[] = leave.length
    ? leave.map((x, i) => callStep(`end${i + 1}`, x, params))
    : [todo('end1', '待填：收尾', '关掉打开的界面、退出玩法，回到能连着再跑一次的状态；先判断再退出')]
  return {
    kind: 'gametest-scenario',
    schemaVersion: 5,
    name: goal,
    note: goal,
    tags: [...new Set([...(input.tags ?? []), 'agent'])],
    ...(input.covers?.length ? { covers: input.covers } : {}),
    ...(Object.keys(params).length ? { params } : {}),
    setup: [
      {
        id: 'prep',
        action: 'group',
        title: '准备环境',
        note: '进地图、执行 GM、准备数据，让开始段能直接从正常流程走',
        do: prep,
      },
      {
        id: 'check',
        action: 'group',
        title: '前置检测',
        note: '开始前确认配置、资源、状态都在：不满足时测试标「环境受阻」，不算失败',
        do: [todo('check1', '待填：检查前置', '用对象判断或表达式检查前置条件，例如界面能打开、数据表里有这一行')],
      },
    ],
    steps: [
      todo('do1', '待填：操作', `按正常游戏流程操作（点界面、按键、移动）：${goal}`),
      todo('verify1', '待填：检查结果', '同一时刻的几项检查合成一个 assert（cond.all），断言实际要的值'),
    ],
    teardown: end,
  } as GtScript
}
