/**
 * GameTest 回归总览（GameTest 全面审视 M1 / M4 / A7）的纯计算：服务端读 history.json、场景列表、Agent 指标，
 * 交给这里算出总览页要画的东西。前后端都不各算一份，单测只测这里。
 *
 * - 一次运行的结论：passed / failed / blocked（前置不满足）/ aborted（游戏被停止）/ flaky（失败后自动重跑过了，包 C 的 M4）。
 *   blocked、aborted 不是测试结论，算通过率和「时好时坏」时跳过；人按了停止的也是 aborted，另带 cancelled（GameTest 2.21.0）
 * - 按表跑的一行（history 的键是「场景#行名」）当成一条单独的线，名字后面带行名
 */

export type GtRunOutcome = 'passed' | 'failed' | 'blocked' | 'aborted' | 'flaky'

/** history.json 里的一条（GameTest GameTestHistory::MakeEntry；category 是包 C 的失败归类，没有时不带） */
export interface GtHistoryEntry {
  runId?: string
  succeeded?: boolean
  outcome?: string
  startedAtUtc?: string
  durationMs?: number
  failedStep?: number
  message?: string
  revision?: number
  row?: string
  category?: string
  abortedReason?: string
  cancelled?: boolean
}

/** 一条线的状态：新坏的（上一次过、这次没过）、一直红、时好时坏、正常（最近一次通过）、没结论（只有 b / a） */
export type GtLineState = 'newBroken' | 'alwaysRed' | 'flaky' | 'red' | 'ok' | 'none'

export interface GtOverviewLine {
  /** history 的键：场景路径，按表跑的行是「场景#行名」 */
  key: string
  scenario: string
  row?: string
  name: string
  tags: string[]
  /** 最近 MATRIX_COLS 次，最新在前 */
  cells: {
    outcome: GtRunOutcome
    /** 人按了停止（outcome 是 aborted） */
    cancelled?: boolean
    runId?: string
    at?: string
    ms?: number
    step?: number
    message?: string
  }[]
  /** 通过率（0–1），只算有结论的；一次都没有时没有这个字段 */
  passRate?: number
  /** 最近一次的耗时 */
  lastMs?: number
  state: GtLineState
  /** 时好时坏时的说明数据：最近 judged 次里失败几次 */
  flakyFails?: number
  flakyOf?: number
  category?: string
}

export interface GtOverviewTotals {
  lines: number
  /** 最近一轮（每条线最近一次）的结论个数 */
  passed: number
  failed: number
  blocked: number
  aborted: number
  flaky: number
  newBroken: number
  alwaysRed: number
  /** 最近一轮的通过率（只算有结论的） */
  passRate?: number
  lastAt?: string
  /** 最近一轮各线耗时之和、上一轮之和 */
  durationMs: number
  prevDurationMs?: number
}

export interface GtAgentError {
  code: string
  count: number
  /** 最近一次的说明原文，生成技能补充建议用 */
  example?: string
}

export interface GtAgentStats {
  days: number
  validates: number
  validateFails: number
  runs: number
  /** 跑失败的类别（包 C 的 T1：env / locate / timeout / value / script / crash，没有归类的记 unknown） */
  failCats: Record<string, number>
  top: GtAgentError[]
  /** 从第一次校验到第一次通过的脚本：平均校验失败几次、跑几次 */
  firstPass?: { scripts: number; validateFails: number; runs: number }
}

export interface GtOverview {
  lines: GtOverviewLine[]
  totals: GtOverviewTotals
  agent: GtAgentStats
}

/** 矩阵画最近几次（效果图 3：14 格） */
export const MATRIX_COLS = 14
/** 判「时好时坏」往前看几次有结论的运行 */
export const FLAKY_WINDOW = 10
/** 一直红：最近这么多次有结论的都失败、窗口里一次没过 */
export const ALWAYS_RED_MIN = 3
/** Agent 常错：只看最近几天 */
export const AGENT_DAYS = 7
/** 技能补充建议：同一个错误码最近几天至少这么多次才提 */
export const SUGGEST_MIN = 3

export function outcomeOfEntry(e: GtHistoryEntry): GtRunOutcome {
  if (e.outcome === 'blocked' || e.outcome === 'aborted' || e.outcome === 'flaky') return e.outcome
  return e.succeeded === true ? 'passed' : 'failed'
}

const judged = (o: GtRunOutcome) => o !== 'blocked' && o !== 'aborted'
const good = (o: GtRunOutcome) => o === 'passed'

/**
 * 一条线的状态。时好时坏：最近 FLAKY_WINDOW 次有结论的运行里，和最近一次同一版脚本（revision）的那些，
 * 过和不过来回变了两次以上（只变一次是「坏了」或「修好了」），或者最近一次就是 flaky
 */
export function lineState(entries: GtHistoryEntry[]): Pick<GtOverviewLine, 'state' | 'flakyFails' | 'flakyOf'> {
  const all = entries.map((e) => ({ o: outcomeOfEntry(e), rev: e.revision ?? 0 }))
  const j = all.filter((x) => judged(x.o))
  if (!j.length) return { state: 'none' }
  const rev = j[0].rev
  const win = j.slice(0, FLAKY_WINDOW).filter((x) => x.rev === rev)
  let flips = 0
  for (let i = 1; i < win.length; i++) if (good(win[i].o) !== good(win[i - 1].o)) flips++
  const fails = win.filter((x) => !good(x.o)).length
  if (j[0].o === 'flaky' || flips >= 2) return { state: 'flaky', flakyFails: fails, flakyOf: win.length }
  if (good(j[0].o)) return { state: 'ok' }
  if (j.length > 1 && good(j[1].o)) return { state: 'newBroken' }
  const head = j.slice(0, FLAKY_WINDOW)
  if (head.length >= ALWAYS_RED_MIN && !head.some((x) => good(x.o))) return { state: 'alwaysRed' }
  return { state: 'red' }
}

export interface GtScenarioMeta {
  relativePath: string
  name: string
  tags: string[]
}

/** history 的键 → 场景和行（按表跑的行是「场景#行名」） */
export function splitKey(key: string): { scenario: string; row?: string } {
  const i = key.indexOf('#')
  return i < 0 ? { scenario: key } : { scenario: key.slice(0, i), row: key.slice(i + 1) }
}

/** 每条线：场景列表里有的才算（删掉的脚本的旧历史不进总览）；tag 给了只留带这个 tag 的 */
export function buildLines(
  history: Record<string, GtHistoryEntry[]>,
  scenarios: GtScenarioMeta[],
  tag?: string,
): GtOverviewLine[] {
  const meta = new Map(scenarios.map((s) => [s.relativePath, s]))
  const out: GtOverviewLine[] = []
  for (const [key, list] of Object.entries(history)) {
    if (!Array.isArray(list) || !list.length) continue
    const { scenario, row } = splitKey(key)
    const m = meta.get(scenario)
    if (!m || (tag && !m.tags.includes(tag))) continue
    const cells = list.slice(0, MATRIX_COLS).map((e) => ({
      outcome: outcomeOfEntry(e),
      ...(e.cancelled ? { cancelled: true } : {}),
      ...(e.runId ? { runId: e.runId } : {}),
      ...(e.startedAtUtc ? { at: e.startedAtUtc } : {}),
      ...(typeof e.durationMs === 'number' ? { ms: e.durationMs } : {}),
      ...(e.failedStep ? { step: e.failedStep } : {}),
      ...(e.message || e.abortedReason ? { message: e.message || e.abortedReason } : {}),
    }))
    const scored = cells.filter((c) => judged(c.outcome))
    const passRate = scored.length ? scored.filter((c) => good(c.outcome)).length / scored.length : undefined
    out.push({
      key,
      scenario,
      ...(row ? { row } : {}),
      name: m.name,
      tags: m.tags,
      cells,
      ...(passRate !== undefined ? { passRate } : {}),
      ...(typeof list[0].durationMs === 'number' ? { lastMs: list[0].durationMs } : {}),
      ...lineState(list),
      ...(list[0].category ? { category: list[0].category } : {}),
    })
  }
  // 要先看的排前面：新坏的、一直红、时好时坏、其余红的、正常的；同类按路径
  const rank: Record<GtLineState, number> = { newBroken: 0, alwaysRed: 1, flaky: 2, red: 3, ok: 4, none: 5 }
  return out.sort((a, b) => rank[a.state] - rank[b.state] || a.key.localeCompare(b.key))
}

export function totalsOf(lines: GtOverviewLine[]): GtOverviewTotals {
  const t: GtOverviewTotals = {
    lines: lines.length,
    passed: 0,
    failed: 0,
    blocked: 0,
    aborted: 0,
    flaky: 0,
    newBroken: 0,
    alwaysRed: 0,
    durationMs: 0,
  }
  let prev = 0
  let hasPrev = false
  for (const l of lines) {
    const last = l.cells[0]
    if (!last) continue
    t[last.outcome === 'flaky' ? 'flaky' : last.outcome]++
    if (l.state === 'newBroken') t.newBroken++
    if (l.state === 'alwaysRed') t.alwaysRed++
    t.durationMs += last.ms ?? 0
    if (l.cells[1]) {
      prev += l.cells[1].ms ?? 0
      hasPrev = true
    }
    if (last.at && (!t.lastAt || last.at > t.lastAt)) t.lastAt = last.at
  }
  // 「时好时坏」的个数按线的状态数（最近一次刚好过了的时好时坏也算），最近一次是 flaky 的已在上面计进去
  t.flaky = lines.filter((l) => l.state === 'flaky').length
  const scored = t.passed + t.failed + lines.filter((l) => l.cells[0]?.outcome === 'flaky').length
  if (scored) t.passRate = t.passed / scored
  if (hasPrev) t.prevDurationMs = prev
  return t
}

/** Agent 用 ue_gametest 的记录（服务端 gt-stats/events.ts 记的）：v 校验、r 跑、p 跑通过、f 跑失败 */
export type GtAgentEvent =
  | { t: 'v'; at: number; s?: string; codes: string[]; msgs?: Record<string, string> }
  | { t: 'r'; at: number; s?: string }
  | { t: 'p'; at: number; s?: string; runId?: string }
  | { t: 'f'; at: number; s?: string; runId?: string; c?: string }

export function agentStats(events: GtAgentEvent[], now: number, days = AGENT_DAYS): GtAgentStats {
  const since = now - days * 86_400_000
  const recent = events.filter((e) => e.at >= since)
  const codes = new Map<string, GtAgentError>()
  const failCats: Record<string, number> = {}
  let validates = 0
  let validateFails = 0
  let runs = 0
  for (const e of recent) {
    if (e.t === 'v') {
      validates++
      if (e.codes.length) validateFails++
      for (const code of new Set(e.codes)) {
        const x = codes.get(code) ?? { code, count: 0 }
        x.count++
        if (e.msgs?.[code]) x.example = e.msgs[code]
        codes.set(code, x)
      }
    } else if (e.t === 'r') runs++
    else if (e.t === 'f') failCats[e.c || 'unknown'] = (failCats[e.c || 'unknown'] ?? 0) + 1
  }
  const top = [...codes.values()].sort((a, b) => b.count - a.count || a.code.localeCompare(b.code)).slice(0, 5)
  return { days, validates, validateFails, runs, failCats, top, ...firstPassOf(events) }
}

/** 每份脚本从第一条记录到第一次通过：校验失败几次、跑了几次（看全部记录，不只最近几天） */
function firstPassOf(events: GtAgentEvent[]): Pick<GtAgentStats, 'firstPass'> {
  const per = new Map<string, { v: number; r: number; done: boolean }>()
  for (const e of [...events].sort((a, b) => a.at - b.at)) {
    if (!e.s) continue
    const x = per.get(e.s) ?? { v: 0, r: 0, done: false }
    per.set(e.s, x)
    if (x.done) continue
    if (e.t === 'v' && e.codes.length) x.v++
    if (e.t === 'r') x.r++
    if (e.t === 'p') x.done = true
  }
  const done = [...per.values()].filter((x) => x.done)
  if (!done.length) return {}
  const avg = (f: (x: { v: number; r: number }) => number) =>
    Math.round((done.reduce((n, x) => n + f(x), 0) / done.length) * 10) / 10
  return { firstPass: { scripts: done.length, validateFails: avg((x) => x.v), runs: avg((x) => x.r) } }
}

/** 技能补充建议：最近几天出现 SUGGEST_MIN 次以上的错误码 */
export const suggestions = (a: GtAgentStats) => a.top.filter((x) => x.count >= SUGGEST_MIN)

/** 给 Agent 的「把常错补进技能」提示词（用户点了才发，发前能改） */
export function skillSuggestPrompt(list: GtAgentError[], days: number): string {
  const lines = list.map((x) => `- ${x.code}：${x.count} 次${x.example ? `，例：${x.example}` : ''}`)
  return [
    `最近 ${days} 天 Agent 写 GameTest 脚本时 ue_gametest action=validate 反复报这些错误：`,
    ...lines,
    '',
    '请读 UE 插件的技能 ue-gametest-authoring（核心部分）和 look what=docs 的相关写法，判断每一条是技能没写清、写法容易误会，还是文档缺例子；',
    '给出要补进技能的具体条目（每条一两句，能直接照做），说明放在哪一节。改技能前先列出改法让我确认，我同意后再改。',
  ].join('\n')
}
