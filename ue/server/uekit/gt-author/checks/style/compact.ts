import { issue, type Issue } from '../types.ts'
import { inRecorded, isObj, label, type Row, type StyleRule } from './ctx.ts'

/**
 * 「写简洁」的几条硬指标（碰杯 SHIPPING 宏对话复盘 2026-12-01，guide#写简洁）：
 * 碰杯脚本 38 KB，大半是「循环 + Lua 节点 + 存变量」的轮询、十几行的 Lua 节点和几百字的调试日记式 note。
 * 这几条只报 warning，Agent 照提示收紧即可。
 */

/** 循环里只读值、不做操作的动作：这种循环其实就是「等到某个值」 */
const READ_ONLY = new Set(['lua', 'luafn', 'api', 'set', 'obj.call', 'obj.find'])

const doOf = (s: Record<string, unknown>) => (Array.isArray(s.do) ? (s.do as unknown[]).filter(isObj) : [])

/** 「循环 + 读一下 + 存变量」轮询：每帧一轮、max 按轮数算，180 轮可能只撑 9 秒（碰杯 p_obj） */
export const loopPoll: StyleRule = {
  name: 'loop-poll',
  run({ slots }) {
    const out: Issue[] = []
    for (const rows of slots.values())
      for (const r of rows) {
        const s = r.step
        if (s.action !== 'loop' || inRecorded(r) || (s.until === undefined && s.while === undefined)) continue
        const body = doOf(s)
        if (!body.length || !body.every((b) => READ_ONLY.has(String(b.action)))) continue
        const gap = typeof s.gapMs === 'number' && s.gapMs > 0
        out.push(
          issue(
            r,
            'style_loop_poll',
            `循环里只读值、不做操作，其实是在「等到某个值」：改成一步 wait until=cond（cond 直接写那个值，例如 {"obj": "cg", "prop": "@#State", "equals": 2}，guide#写简洁），用 timeoutMs 按时间收口。` +
              (gap
                ? ''
                : '现在没写 gapMs，每帧跑一轮，max 是轮数不是时间——180 轮可能只撑几秒，异步加载慢一点就跑满了。'),
            'warning',
          ),
        )
      }
    return out
  },
}

/** Lua 节点最多几行：再长就是业务逻辑，放函数库（luafn）才有人维护、几份脚本能共用 */
const LUA_LINES_MAX = 10

const luaLines = (code: unknown) =>
  Array.isArray(code) ? code.length : typeof code === 'string' ? code.split('\n').filter((l) => l.trim()).length : 0

export const luaLong: StyleRule = {
  name: 'lua-long',
  run({ slots }) {
    const out: Issue[] = []
    for (const rows of slots.values())
      for (const r of rows) {
        if (r.step.action !== 'lua' || inRecorded(r)) continue
        const n = luaLines(r.step.code)
        if (n <= LUA_LINES_MAX) continue
        out.push(
          issue(
            r,
            'style_lua_long',
            `Lua 节点有 ${n} 行（建议不超过 ${LUA_LINES_MAX} 行）：取对象改用 objects 里的 {"lua": 路径}，读值写进条件，调函数用 obj.call；剩下确实要写的放面板函数库（luafn），节点里只调它`,
            'warning',
          ),
        )
      }
    return out
  },
}

/** note 只写「为什么这样做」：实测经过、版本差异写进提交说明或场景根 README，写进 note 会过时（碰杯 events 基线那段） */
const NOTE_MAX = 120
const LIST_MAX = 20

export const noteLong: StyleRule = {
  name: 'note-long',
  run({ slots }) {
    const long: Row[] = []
    for (const rows of slots.values())
      for (const r of rows)
        if (!inRecorded(r) && typeof r.step.note === 'string' && [...r.step.note].length > NOTE_MAX) long.push(r)
    if (!long.length) return []
    const names = long.slice(0, LIST_MAX).map(label).join('、')
    const more = long.length > LIST_MAX ? ` 等 ${long.length} 步` : ''
    return [
      issue(
        long.length === 1 ? long[0] : undefined,
        'style_note_long',
        `这些步骤的 note 超过 ${NOTE_MAX} 字：${names}${more}。note 只写这一步为什么这样做、判断依据（一两句）；实测经过、版本差异、踩坑记录写进提交说明或场景根 README，写在 note 里版本一变就过时`,
        'warning',
      ),
    ]
  },
}

/** 回归脚本要写 covers：改到这些代码时面板据此提示该跑哪份脚本（ue_gametest look what=covers） */
export const noCovers: StyleRule = {
  name: 'no-covers',
  run({ env }) {
    const self = env.self.replace(/\\/g, '/')
    if (!/^regression\//i.test(self)) return []
    const covers = env.doc.covers
    if (Array.isArray(covers) && covers.some((c) => typeof c === 'string' && c.trim())) return []
    return [
      issue(
        undefined,
        'style_no_covers',
        '回归脚本没写 covers：顶层加 "covers": ["**/<模块目录>/**", "**/Excel/<模块>/**"]（相对项目根的路径通配），写清这份脚本覆盖哪些代码和配置。改到这些文件时面板会提示 Agent 跑这份脚本验证，没写时只能按 tags 里的模块名猜',
        'warning',
      ),
    ]
  },
}
