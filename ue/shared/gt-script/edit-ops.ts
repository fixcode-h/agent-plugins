import { getAt, placeOf } from './path.ts'
import { ensureIds, move, remove, replace } from './script.ts'
import type { GtPath, GtScript, GtStep } from './types.ts'
import { findPath, usedIds } from './walk.ts'

/**
 * ue_gametest action=edit 的改法（碰杯复盘 U4）：Agent 按步骤 id 改一份场景，不用每次整份重写 JSON。
 * 那次测试里 Agent 为了改一个参数把 200 多行的场景整份重写了 9 次，两次把别人的步骤写丢了。
 * 纯函数：输入场景和改法，输出新场景（不改传入的对象）；任何一条改法做不了就整个失败、说清是哪一条，
 * 不留半截。存盘前的校验、签出、写文件在服务端（gt-edit-tool.ts）。
 */
export type EditOp =
  | { op: 'insert'; steps?: GtStep[]; step?: GtStep; after?: string; before?: string; section?: Section }
  | { op: 'replace'; id: string; step: GtStep }
  | { op: 'set'; id: string; params?: Record<string, unknown>; fields?: Record<string, unknown> }
  | { op: 'remove'; id: string }
  | { op: 'move'; id: string; after?: string; before?: string; section?: Section }
  /** 改场景顶层（objects、vars、params、name、tags…），值写 null 删掉；三段和 kind / schemaVersion 不走这里 */
  | { op: 'doc'; fields: Record<string, unknown> }

type Section = 'setup' | 'steps' | 'teardown'
const SECTIONS = new Set<string>(['setup', 'steps', 'teardown'])

export interface EditOpsResult {
  doc: GtScript
  /** 每条改法动到的步骤 id（insert 是新步骤发到的 id），回给 Agent 接着引用 */
  changed: string[][]
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const isStep = (v: unknown): v is GtStep => isObj(v) && typeof v.action === 'string' && !!v.action

/** 插到哪：after / before 某个 id，或某段的末尾（section） */
function slotOf(
  doc: GtScript,
  o: { after?: string; before?: string; section?: string },
): { slot: GtPath; index: number } | { error: string } {
  const anchor = o.after ?? o.before
  if (anchor !== undefined) {
    const p = findPath(doc, anchor)
    const place = p && placeOf(doc, p)
    if (!place) return { error: `找不到步骤 ${anchor}` }
    return { slot: place.slot, index: place.index + (o.after !== undefined ? 1 : 0) }
  }
  const section = o.section ?? 'steps'
  if (!SECTIONS.has(section)) return { error: `section 只能是 setup / steps / teardown` }
  const arr = getAt(doc, [section])
  return { slot: [section] as GtPath, index: Array.isArray(arr) ? arr.length : 0 }
}

/** 插入：Agent 自己给的 id 不撞就留着（后面的改法、to / through 要用），撞了重新发 */
function insertSteps(doc: GtScript, slot: GtPath, index: number, steps: GtStep[]) {
  const out = structuredClone(doc)
  const used = usedIds(out)
  const fresh = steps.map((s) => {
    const c = structuredClone(s)
    if (typeof c.id === 'string' && used.has(c.id)) delete c.id
    if (typeof c.id === 'string') used.add(c.id)
    return c
  })
  let arr = getAt(out, slot)
  if (!Array.isArray(arr)) {
    ;(out as Record<string, unknown>)[slot[0] as string] = []
    arr = getAt(out, slot)
  }
  ;(arr as unknown[]).splice(index, 0, ...fresh)
  const done = ensureIds(out)
  const ids = fresh.map((_, i) => String((getAt(done, [...slot, index + i]) as GtStep).id))
  return { doc: done, ids }
}

/** 改参数：params 里写 null 表示删掉这个参数；fields 改步骤上别的字段（title、note、enabled、timeoutMs…） */
function setFields(step: GtStep, params?: Record<string, unknown>, fields?: Record<string, unknown>) {
  const next = structuredClone(step)
  if (params) {
    const p = isObj(next.params) ? next.params : {}
    for (const [k, v] of Object.entries(params))
      if (v === null) delete p[k]
      else p[k] = v
    next.params = p
  }
  for (const [k, v] of Object.entries(fields ?? {})) {
    if (k === 'id' || k === 'action') continue
    if (v === null) delete next[k]
    else next[k] = v
  }
  return next
}

/** 顶层不许经 doc 改的：三段用 insert / move，kind / schemaVersion 是格式本身 */
const DOC_FIXED = new Set(['setup', 'steps', 'teardown', 'kind', 'schemaVersion'])

function setDoc(doc: GtScript, fields: unknown): { doc: GtScript; ids: string[] } | { error: string } {
  if (!isObj(fields) || !Object.keys(fields).length) return { error: 'doc 要给 fields：{objects: …, vars: …}' }
  const bad = Object.keys(fields).filter((k) => DOC_FIXED.has(k))
  if (bad.length) return { error: `doc 不改 ${bad.join('、')}（三段的步骤用 insert / move / remove）` }
  const next = structuredClone(doc) as Record<string, unknown>
  for (const [k, v] of Object.entries(fields))
    if (v === null) delete next[k]
    else next[k] = structuredClone(v)
  return { doc: next as GtScript, ids: [] }
}

function applyOne(doc: GtScript, o: EditOp): { doc: GtScript; ids: string[] } | { error: string } {
  if (o.op === 'doc') return setDoc(doc, o.fields)
  if (o.op === 'insert') {
    const steps = o.steps ?? (o.step ? [o.step] : [])
    if (!steps.length || !steps.every(isStep)) return { error: 'insert 要给 steps（或 step），每步要有 action' }
    const at = slotOf(doc, o)
    if ('error' in at) return at
    return insertSteps(doc, at.slot, at.index, steps)
  }
  const p = typeof o.id === 'string' ? findPath(doc, o.id) : undefined
  if (!p) return { error: `找不到步骤 ${String(o.id)}（先 look 或 validate 看现有的 id）` }
  if (o.op === 'remove') {
    const next = remove(doc, [p])
    return next ? { doc: next, ids: [o.id] } : { error: `删不掉 ${o.id}` }
  }
  if (o.op === 'replace') {
    if (!isStep(o.step)) return { error: 'replace 要给 step（带 action）' }
    const r = replace(doc, p, { ...o.step, id: o.id })
    return r ? { doc: r.doc, ids: [o.id] } : { error: `换不了 ${o.id}` }
  }
  if (o.op === 'set') {
    if (!isObj(o.params) && !isObj(o.fields)) return { error: 'set 要给 params 或 fields' }
    const r = replace(doc, p, setFields(getAt(doc, p) as GtStep, o.params, o.fields))
    return r ? { doc: r.doc, ids: [o.id] } : { error: `改不了 ${o.id}` }
  }
  if (o.op === 'move') {
    if (o.after === o.id || o.before === o.id) return { error: 'move 的位置不能是它自己' }
    const at = slotOf(doc, o)
    if ('error' in at) return at
    const r = move(doc, p, at.slot, at.index)
    return r ? { doc: r.doc, ids: [o.id] } : { error: `挪不了 ${o.id}（不能挪进它自己里面）` }
  }
  return { error: `不认识的 op：${String((o as { op?: unknown }).op)}（insert / replace / set / remove / move / doc）` }
}

/** 按顺序做完全部改法；有一条做不了就整个不改，error 写第几条、为什么 */
export function applyEditOps(doc: GtScript, ops: unknown): EditOpsResult | { error: string } {
  if (!Array.isArray(ops) || !ops.length) return { error: 'edits 要是数组：[{op, id?, …}]' }
  let cur = doc
  const changed: string[][] = []
  for (const [i, raw] of ops.entries()) {
    if (!isObj(raw)) return { error: `第 ${i + 1} 条改法不是对象` }
    const r = applyOne(cur, raw as EditOp)
    if ('error' in r) return { error: `第 ${i + 1} 条（${String(raw.op)}）：${r.error}` }
    cur = r.doc
    changed.push(r.ids)
  }
  return { doc: cur, changed }
}
