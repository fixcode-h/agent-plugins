import { GT_DOCS } from './bundle.gen.ts'
import type { GtDocAction, GtDocsBundle, GtDocSection } from './types.ts'

/**
 * ue_gametest look what=docs：查打包进插件的 GameTest 文档（UEKit 的 game-test*.md 含配方，加上本插件的写测试做法 guide.md），按小节返回。
 * 为什么有它：文档只在 UEKit 仓库，用户 UE 项目里只有 GameTest 源码，Agent 查不到写法就去读 C++（2026-11-30 用户反馈）。
 * 不给 query 回目录；query 是小节 id（目录里的 test#动作、script#4.5）就回那一节；
 * 否则按词打分：动作名完全对上先回动作清单里那一行，再回分数最高的几节全文，其余命中的只列标题。
 * 纯函数、不碰磁盘和编辑器，编辑器没开也能用；返回控制在 STRUCT_MAX 以内（ADR 0067 读结构的上限）
 */

/** 全文最多回几节、合计多少字（留出 JSON 外壳的余量） */
const FULL_MAX = 3
const BUDGET = 10000

const norm = (s: string) => s.toLowerCase()

/** 查询切词：空白和中文标点分开；`events.watch`、`@events`、`obj` 这类保持原样 */
const terms = (q: string) =>
  norm(q)
    .split(/[\s,，、;；]+/)
    .map((t) => t.trim())
    .filter(Boolean)

function count(hay: string, needle: string) {
  let n = 0
  for (let i = hay.indexOf(needle); i >= 0 && n < 20; i = hay.indexOf(needle, i + needle.length)) n++
  return n
}

function score(s: GtDocSection, ts: string[]) {
  const title = norm(s.title)
  const body = norm(s.text)
  let total = 0
  let hit = 0
  for (const t of ts) {
    const inTitle = title.includes(t) ? 10 : 0
    // 反引号里的原样写法（`events.watch`、`@events.<名字>`）权重高：多半就是要查的那个字段或动作
    const exact = count(body, `\`${t}`) * 3
    const loose = count(body, t)
    if (inTitle || loose) hit++
    total += inTitle + exact + loose
  }
  // 每个词都命中的小节优先，多词查询不被单个高频词带偏
  return hit === ts.length ? total * 2 : total
}

const actionLine = (a: GtDocAction) => ({
  name: a.name,
  params: a.params,
  ...(a.target ? { target: true } : {}),
  ...(a.editorOnly ? { editorOnly: true } : {}),
  // 步间隔只停在看得见的动作后面（GameTest 2.15.0）：Agent 据此知道哪些步骤之后会停
  ...(a.visible ? { visible: true } : {}),
  ...(a.module !== 'GameTest' ? { module: a.module } : {}),
  summary: a.summary,
})

/** 动作清单（编辑器没开时 look what=actions 也用它），filter 按名字或说明筛 */
export function docActions(filter?: string, docs: GtDocsBundle = GT_DOCS) {
  const f = filter ? norm(filter) : ''
  const list = docs.actions.filter((a) => !f || norm(a.name).includes(f) || norm(a.summary).includes(f))
  return {
    version: docs.version,
    common: docs.common,
    count: list.length,
    actions: list.map(actionLine),
  }
}

export interface LookDocsResult {
  version: string
  source: string
  hint?: string
  note?: string
  toc?: string[]
  actions?: ReturnType<typeof actionLine>[]
  sections?: GtDocSection[]
  more?: string[]
}

export function lookDocs(query?: string, docs: GtDocsBundle = GT_DOCS): LookDocsResult {
  const q = (query ?? '').trim()
  const base = { version: docs.version, source: 'UEKit docs/game-test*.md + 写测试的做法 guide.md（随 UE 插件打包）' }
  if (!q)
    return {
      ...base,
      hint: '给 query 查写法（动作名、字段名、@events、条件、守护…），或直接给目录里的 id 读那一节。recipe# 是可直接抄的片段，guide# 是写测试的做法',
      toc: docs.sections.map((s) => `${s.id}  ${s.title}`),
    }
  const byId = docs.sections.find((s) => s.id === q)
  if (byId) return { ...base, sections: [byId] }
  const ts = terms(q)
  const actions = docs.actions.filter((a) => ts.includes(norm(a.name))).map(actionLine)
  const ranked = docs.sections
    .map((s) => ({ s, n: score(s, ts) }))
    .filter((x) => x.n > 0)
    .sort((a, b) => b.n - a.n)
  const full: GtDocSection[] = []
  let used = JSON.stringify(actions).length
  for (const { s } of ranked) {
    if (full.length >= FULL_MAX) break
    // 第一节再长也给（最多 BUDGET 字），后面的放不下就只列标题
    const text = full.length ? s.text : s.text.slice(0, BUDGET)
    if (full.length && used + text.length > BUDGET) continue
    full.push(text === s.text ? s : { ...s, text: `${text}\n…（这一节太长，截断了）` })
    used += text.length
  }
  const shown = new Set(full.map((s) => s.id))
  const others = ranked.filter((x) => !shown.has(x.s.id)).slice(0, 12)
  if (!full.length && !actions.length)
    return { ...base, note: `文档里没找到「${q}」：换个说法，或不给 query 看目录`, toc: docs.sections.map((s) => s.id) }
  return {
    ...base,
    ...(actions.length ? { actions } : {}),
    sections: full,
    ...(others.length ? { more: others.map((x) => `${x.s.id}  ${x.s.title}`) } : {}),
  }
}
