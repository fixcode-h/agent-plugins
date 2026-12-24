import type { McpResult } from '../../../sdk/server.ts'
import { runOp, type OpCtx } from '../ops.ts'
import { out, str } from '../toolkit.ts'
import { mcpText } from '../util.ts'
import { retryItems } from './retry.ts'
import './actions/asset.ts'
import './actions/call.ts'
import './actions/blueprint.ts'
import './actions/props.ts'
import { noBatchMessage } from './no-batch.ts'
import { batchEntry, batchKeys, opsOf, toolOfOp, type BatchEntry } from './registry.ts'
import { deleteProblem } from '../safety/select-check.ts'
import { noChange } from '../safety/touched.ts'
import { resolveTargets } from './targets.ts'
import { applied, readReport, type ReportStep } from './undo.ts'

/**
 * 批量执行（设计稿 designs/UE资源与蓝图批量操作-设计稿.md）：同一个工具动作作用到多个资源。
 * 展开、演练、回滚都在 UELink 里（2.14 的批量作业），面板这边只解析目标、按注册表拼参数、把结果整理成按资源的汇总。
 * 回包不超过 ~4000 字：每个资源一行，失败的在前；读的结果整体不大时直接附上，大了只给 report 文件路径
 */

/** 汇总里每个资源一行最多多少字 */
const LINE_MAX = 160
/** 读的结果整体不超过这么多字时直接附在回包里（读结构的上限） */
const INLINE_MAX = 12000
/** 汇总行合计最多多少字 */
const LINES_MAX = 3500

/** 批量自己的参数：所有能批量的工具都有，从这里拼进 schema */
export const BATCH_PROPS = {
  paths: { type: 'array', items: { type: 'string' } },
  items: { type: 'array', items: { type: 'object' } },
  itemsFile: {
    type: 'string',
    description: 'JSON 文件路径（内容同 items），每项参数不同又超过上限时用',
  },
  select: {
    type: 'object',
    description:
      '按条件选资源，可组合：path 目录（可给数组）、class 资源类型、parent 父类（含间接继承）、name / exclude 名字通配符（如 "*_Boss"，带 / 比对路径）、prefix、tags、recursive=false；kind="actor" 按 class / tag / prefix 选关卡 Actor',
  },
  onError: { type: 'string', enum: ['rollback', 'keep'] },
  retry: { type: 'string' },
  expect: { type: 'number', description: '用 select 批量删除时写演练看到的个数，对不上不删' },
}

export const BATCH_HINT =
  '\n批量（多个资源做同样的读或改时一次调，别逐个调）：优先 select 按条件选、不限个数（例 select={path:"/Game/Enemies", class:"Blueprint", parent:"BP_EnemyBase", exclude:"*_Old"}）；paths（路径数组）/ items（[{path, vars?, ...这一项的参数}]）逐个列出超过设置的上限（默认 20 个）时这次调用直接拦下不执行，每项参数不同的用 itemsFile。字符串里 {name} {path} {vars.键} 按资源替换。' +
  '写操作的 select 至少写 path / parent / name / prefix / tags 里的一个；用 select 删除要先 dryRun=true 看清单，再带 expect=个数。' +
  '写操作先整批演练、全过才真改，失败默认撤回整批（onError=keep 保留成功的；撤不回的在 cannotRollback）；retry=上一批的作业号 只重做没成的。回包按资源汇总（unchanged 是其中本来就一样、没有改动的），全部结果在 report 文件。'

/** 一个值的一行摘要：数组给个数、短的标量原样、对象给键数 */
function brief(res: Record<string, unknown> | undefined) {
  if (!res) return ''
  const parts: string[] = []
  for (const [k, v] of Object.entries(res)) {
    if (['ok', 'path', 'instance', 'defaulted'].includes(k)) continue
    if (Array.isArray(v)) parts.push(`${k}=${v.length}`)
    else if (v && typeof v === 'object') {
      const status = (v as { status?: unknown }).status
      parts.push(status !== undefined ? `${k}=${status}` : `${k}{${Object.keys(v).length}}`)
    } else if (v !== undefined && String(v).length <= 40) parts.push(`${k}=${v}`)
  }
  return parts.join(' ')
}

/** 一个资源改了什么：结果里（含 bp.edit 每步、展开后的 each、DataTable 的 rows）带 prev / value 的，写成「名字: 原值 → 新值」，最多 3 条 */
export function changes(res: Record<string, unknown> | undefined, max = 3) {
  const found: string[] = []
  const v = (x: unknown) => (typeof x === 'string' ? x : JSON.stringify(x))
  const walk = (o: unknown, label: string) => {
    if (found.length > max || !o || typeof o !== 'object') return
    if (Array.isArray(o)) return o.forEach((x) => walk(x, label))
    const r = o as Record<string, unknown>
    const name = String(r.row ?? r.name ?? r.prop ?? label)
    if ('prev' in r && ('value' in r || r.skipped)) {
      found.push(
        (r.skipped ? `${name}: 跳过（当前 ${v(r.prev)}）` : `${name}: ${v(r.prev)} → ${v(r.value)}`).slice(0, 120),
      )
      return
    }
    for (const k of ['results', 'each', 'rows']) if (k in r) walk(r[k], name)
  }
  walk(res, '')
  return found.length > max ? [...found.slice(0, max), '…'] : found
}

interface ItemLine {
  path: string
  item?: number
  state: string
  error?: string
  /** 本来就是这样、where 对不上：没写（UELink 2.29 起，state 照旧是 ok） */
  unchanged?: boolean
}

/** 一个资源的一行：没改到的写出来，漏给的函数参数排最前（一行放不下时从后面截） */
function lineOf(it: ItemLine, res: Record<string, unknown> | undefined) {
  const head = `${it.path}  ${it.state}${it.unchanged ? '（没有改动）' : ''}`
  if (it.error) return `${head}  ${it.error}`
  if (!res) return head
  // 没改到的只留「跳过（当前…）」：再写一遍「5 → 5」看着像改过
  const diff = changes(res).filter((x) => !it.unchanged || x.includes(': 跳过（'))
  const lost =
    Array.isArray(res.defaulted) && res.defaulted.length ? `没给、按零值跑的参数：${res.defaulted.join('、')}` : ''
  const rest = diff.length ? diff.join('；') : it.unchanged ? '' : brief(res)
  return [head, lost, rest].filter(Boolean).join('  ')
}

/** UE 每次改动最多列这么多处没跟着变的，列满了说明可能还有 */
const NOT_FOLLOWED_MAX = 10

/**
 * 改了默认值、但自己单独改过所以没跟着变的子蓝图和实例，整批合计。汇总一个资源一行放不下，以前直接丢了：
 * Agent 以为子蓝图都跟着改好了
 */
function notFollowed(steps: ReportStep[]) {
  const found = new Set<string>()
  let more = false
  const walk = (v: unknown) => {
    if (Array.isArray(v)) return v.forEach(walk)
    if (!v || typeof v !== 'object') return
    const r = v as Record<string, unknown>
    if (Array.isArray(r.notPropagated)) {
      for (const x of r.notPropagated) found.add(String(x))
      more ||= r.notPropagated.length >= NOT_FOLLOWED_MAX
    }
    // bp.edit 在每个操作里，一条改多个组件时再套一层 each
    walk(r.results)
    walk(r.each)
  }
  for (const s of applied(steps)) walk(s.result)
  if (!found.size) return ''
  const some = [...found].slice(0, 5)
  return `另有${more ? '至少' : ''} ${found.size} 处自己单独改过，没有跟着变（要一起改就单独改它们）：${some.join('、')}${found.size > some.length ? ' …（全部在 report 的 notPropagated）' : ''}`
}

/** 改了却没撤回来的：2.28 及以前「成功但没撤销信息」写「改动还在」，撤回报错写「回滚失败」 */
const STILL_CHANGED = /改动还在|回滚失败/

/**
 * 整批停下时改了又没撤回来的个数。UELink 2.29 起自己数（cannotRollback，是 0 时不带）；
 * 2.28 及以前没有这个数，改名、删除又都没有回滚，光看 rolledBack 是 0 就说「没有留下改动」，和每一行写的「改动还在」正相反。
 * steps 是结果文件里的每一步，有它最准：2.28 上改好了但编不过、又没撤回来的，那一行只写「编译出错」，看不出改动还在。
 * 读不到结果文件时才按每一行的说明猜，回包里的清单会截短，成功的排在后面先被截掉
 */
export function stuckCount(b: Record<string, unknown>, list: ItemLine[], steps?: ReportStep[]) {
  if (!b.stopped || b.stopped === 'dryRun') return 0
  if (b.cannotRollback !== undefined) return Number(b.cannotRollback) || 0
  // where 对不上跳过的、值本来就一样的：没有改动可撤，不算还在
  if (steps?.length) return applied(steps).filter((s) => !noChange(s.result)).length
  const told = list.filter((x) => STILL_CHANGED.test(x.error ?? '')).length
  // 没列出来的成功项：这一批要整个撤回，还算成功的就是没撤，按还在算
  const hidden =
    list.length < Number(b.items ?? 0) ? Number(b.ok ?? 0) - list.filter((x) => x.state === 'ok').length : 0
  return told + Math.max(hidden, 0)
}

/** 留着的改动怎么办：改名、删除做的时候就写了盘，没有「没保存的改动」可以放弃 */
function stuckHelp(op: unknown) {
  if (op === 'asset.rename')
    return '已经写盘，不能用 action=revert 放弃：要退回就把新名字改回原来的名字（哪几个看 lines 和 report）'
  if (op === 'asset.delete')
    return '已经写盘，不能用 action=revert 放弃：要退回先看 ue_undo 里这一批能不能撤，不能就用版本管理还原（哪几个看 lines 和 report）'
  return '现在还是改过的样子（看 lines 和 report，没保存的可以 ue_asset action=revert 放弃）'
}

/** 中途停下时磁盘和编辑器里是什么样：撤不回来的要说清楚（以前一律写「已撤回」，体检 M06） */
export function stoppedNote(b: Record<string, unknown>, stuck = stuckCount(b, (b.list as ItemLine[]) ?? [])) {
  if (b.stopped === 'dryRun') return '演练有失败，整批没有改'
  const back = Number(b.rolledBack) || 0
  if (stuck)
    return `真改有失败${back ? `，撤回了改好的 ${back} 个` : ''}；另有 ${stuck} 个改了但撤不回来，${stuckHelp(b.op)}`
  return back ? `真改有失败，已撤回改好的 ${back} 个` : '真改有失败就停下了，没有留下改动'
}

/** 一条提醒最多多少字 */
const NOTE_MAX = 500

/**
 * 收尾时写进回包的提醒（ops.ts 的 settle）：和别的对话的改动混在一起、没留成备份、P4 没登记上。
 * 单个操作原样返回，批量的也要带出来，不然 Agent 告诉用户「都删好了、能还原」，提交时才发现变更列表里没有
 */
function warnings(res: Record<string, unknown>) {
  const cut = (v: unknown) => {
    const s = String(v)
    return s.length > NOTE_MAX ? `${s.slice(0, NOTE_MAX)}…` : s
  }
  const vcs = res.vcs as { ok?: boolean; verb?: string; files?: unknown[]; error?: string } | undefined
  return {
    ...(res.warning ? { warning: cut(res.warning) } : {}),
    ...(res.backupNote ? { backupNote: cut(res.backupNote) } : {}),
    // 文件名 lines 里都有，这里只留个数
    ...(vcs
      ? { vcs: { ok: vcs.ok, verb: vcs.verb, files: vcs.files?.length, ...(vcs.error && { error: cut(vcs.error) }) } }
      : {}),
    ...(res.note ? { note: cut(res.note) } : {}),
  }
}

/** 把 UELink 的批量回包整理给 Agent */
export async function formatBatch(res: Record<string, unknown>, write: boolean) {
  const b = (res.batch ?? {}) as Record<string, unknown>
  const report = await readReport(res.report)
  const steps = report?.steps ?? []
  // 每个资源最后一步有结果的（编译 > 改 / 读），拿来写一行摘要
  const byItem = new Map<number, ReportStep>()
  // 演练的结果先放，有真改的再盖上：只演练时也能看到改前改后
  for (const s of steps)
    if (s.item !== undefined && s.state === 'ok' && s.phase !== 'undo' && (s.phase !== 'dryRun' || !byItem.has(s.item)))
      byItem.set(s.item, s)
  const list = (b.list as ItemLine[]) ?? []
  const lines: string[] = []
  let used = 0
  for (const [i, it] of list.entries()) {
    // item 是资源序号（UELink 2.14 把失败的排在前面，列表下标不等于序号）；没有 item 时按下标
    const line = lineOf(it, byItem.get(it.item ?? i)?.result).slice(0, LINE_MAX)
    if (used + line.length > LINES_MAX) {
      lines.push(`…还有 ${list.length - lines.length} 个没列出（看 report 文件）`)
      break
    }
    used += line.length
    lines.push(line)
  }
  const stuck = stuckCount(b, list, steps)
  const alone = notFollowed(steps)
  // unchanged 已经算在 ok / dryRunOk 里：单独列出来，不然「10 个 ok」看不出其实只改了 2 个
  const counts = Object.fromEntries(
    ['ok', 'unchanged', 'failed', 'skipped', 'rolledBack', 'dryRunOk', 'pending']
      .filter((k) => b[k])
      .map((k) => [k, b[k]]),
  )
  const outObj: Record<string, unknown> = {
    job: res.id,
    status: res.status,
    items: b.items,
    ...counts,
    ...(stuck ? { cannotRollback: stuck } : {}),
    ...(b.stopped ? { stopped: stoppedNote(b, stuck) } : {}),
    ...(alone && { notPropagated: alone }),
    lines,
    report: res.report,
    ...(res.history ? { history: res.history } : {}),
    ...warnings(res),
  }
  // 读的：结果整体不大就直接附上，省得 Agent 再去读文件
  if (!write) {
    const results: Record<string, unknown> = {}
    for (const s of byItem.values()) results[String(s.args?.path)] = s.result
    const text = JSON.stringify(results)
    if (text.length <= INLINE_MAX) outObj.results = results
    else
      outObj.note = [
        outObj.note,
        `结果有 ${text.length} 字，没有附上：按 report 文件里 steps[].result 看，或对单个资源再调`,
      ]
        .filter(Boolean)
        .join('\n')
  }
  return outObj
}

function opOf(e: BatchEntry, a: Record<string, unknown>) {
  return typeof e.op === 'function' ? e.op(a) : e.op
}

/** 这个工具登记了能批量的 action（「工具.动作」的动作部分） */
function batchableActions(tool: string) {
  return batchKeys()
    .filter((k) => k.startsWith(`${tool}.`))
    .map((k) => k.slice(tool.length + 1))
}

/**
 * 工具处理函数里调：参数里有批量写法时接手；这个动作批量不了时回一句报错，写清能批量的 action 和找资源该用哪个工具。
 * actions 是工具定义里 action 的全部取值：给了就能把「没有这个 action」（如 Agent 把 select 当成动作）和「这个动作批量不了」分开说
 */
export async function runBatch(
  tool: string,
  a: Record<string, unknown>,
  ctx: OpCtx,
  actions?: string[],
): Promise<McpResult> {
  const e = batchEntry(tool, a.action)
  if (!e) return mcpText(noBatchMessage(tool, a.action, batchableActions(tool), actions), true)
  if (a.dryRun && e.write && !e.dryRun)
    return mcpText(`没有执行：${tool} 的这个动作不支持演练（dryRun），带着它发过去会直接真改`, true)
  if (a.retry) return retryBatch(str(a.retry), e, a, ctx)
  const targets = await resolveTargets(a, ctx, !!e.write)
  if (opOf(e, a) === 'asset.delete' && a.select && !a.paths && 'paths' in targets) {
    const why = deleteProblem(targets.paths, a)
    if (why) return mcpText(why, true)
  }
  const args = {
    ...e.args(a),
    ...targets,
    ...(a.onError ? { onError: a.onError } : {}),
    ...(a.dryRunFirst === false ? { dryRunFirst: false } : {}),
  }
  const res = await runOp(ctx, opOf(e, a), args, e.timeoutMs, { job: true })
  return finishBatch(res, e)
}

/** 批量结果收尾：没做完回作业号；做完了整理汇总（Agent 带 job 再调时也走这里） */
export async function finishBatch(res: Record<string, unknown>, e: BatchEntry | undefined) {
  if (!res.batch) return out(res)
  return out(await formatBatch(res, !!e?.write))
}

/** Agent 带 job 再调：批量作业的结果同样整理成汇总，普通作业原样给出 */
export async function jobResult(res: Record<string, unknown>, tool: string, action: unknown) {
  if (!res.batch) return out(res)
  return finishBatch(res, batchEntry(tool, action))
}

/** 只重做上一批没成的（失败、跳过、被回滚的）：参数照上一批每个资源实际用的，onError 可以重新给 */
async function retryBatch(job: string, e: BatchEntry, a: Record<string, unknown>, ctx: OpCtx) {
  const { op, items, changed } = await retryItems(ctx.project.root, job)
  // 重做的是旧作业报告里的操作，和这次写的动作可以不是一回事：以前 ue_get 带着它能重做一批删除，
  // 工具卡片、权限、用户看到的都是「读属性」
  if (!opsOf(e).includes(op)) {
    const use = toolOfOp(op)
    return mcpText(
      `没有执行：作业 ${job} 做的是 ${op || '（报告里没写操作）'}，不是这次写的动作。${use ? `要重做它用 ${use} retry=${job}` : '它不能用 retry 重做，重新发一次原来的调用'}`,
      true,
    )
  }
  const kept = changed.length
    ? `${changed.length} 个上一批已经改了、改动还在（多半是改完编不过），没有重做，再做一遍会改两次：${changed.slice(0, 10).join('、')}${changed.length > 10 ? ' …' : ''}。用 ue_compile 看错误，在现在的样子上接着修，或先 ue_undo / 放弃改动再重新改`
    : ''
  if (!items.length) return mcpText(kept || `作业 ${job} 里没有要重做的资源：都成功了`, !!kept)
  // 演练要带过去：以前丢了，重做一批删除时写 dryRun=true 也直接真删
  const args = { items, ...(a.dryRun ? { dryRun: true } : {}), ...(a.onError ? { onError: a.onError } : {}) }
  const res = await runOp(ctx, op, args, e.timeoutMs, { job: true })
  if (kept) res.note = [res.note, kept].filter(Boolean).join('\n')
  return finishBatch(res, e)
}
