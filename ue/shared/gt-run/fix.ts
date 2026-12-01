import type { EditOp } from '../gt-script/edit-ops.ts'

/**
 * 失败分诊（GameTest 2.13.0 的 payload.triage）→ 能直接套用的改法（全面审视 A1）。
 * 找不到对象时 GameTest 在屏上找最像的几个控件，给出推荐引用和要换掉的参数名（field）；这里把每个候选转成
 * ue_gametest action=edit 的 edits（和编辑页「套用」同一份），Agent 和人看到的是同一个东西。
 * 纯函数：ue_gametest 的 job / report 回包、报告页的候选卡片都调这里，不各写一份
 */

/** 失败类别：和 GameTest 的 FGameTestTriageRegistry 登记的名字一致 */
export const FAIL_CATEGORIES = ['env', 'crash', 'script', 'locate', 'missed_transient', 'value', 'timeout'] as const
export type FailCategory = (typeof FAIL_CATEGORIES)[number]

export interface TriageCandidate {
  name?: string
  class?: string
  text?: string
  owner?: string
  path?: string
  /** 和要找的差在哪（类对了文字不同、名字相近……） */
  diff?: string[] | string
  score?: number
  /** 推荐引用：能直接替换进步骤 */
  ref?: Record<string, unknown>
  /** 推荐引用此刻命中几个（1 = 唯一） */
  matches?: number
}

export interface Triage {
  category?: string
  why?: string
  next?: string
  candidates?: TriageCandidate[]
  /** 候选要换掉的这一步的参数（target / obj / widget / object） */
  field?: string
  value?: { path?: string; actual?: unknown; say?: string; unresolved?: boolean }
}

/** 报告里的一步（只取这里要的字段） */
export interface FixStepRec {
  id?: string
  path?: string
  index?: number
  action?: string
  status?: string
  message?: string
  warn?: boolean
  superseded?: boolean
  payload?: Record<string, unknown>
}

export interface FixOption {
  /** 候选（原样） */
  candidate: TriageCandidate
  /** 套用这个候选的改法 */
  edits: EditOp[]
}

export interface GtFix {
  /** 失败的步骤 id（没有 id 的步骤给不出改法，只给原因） */
  at?: string
  category?: string
  why?: string
  next?: string
  /** 每个候选一条改法；没有候选（不是 locate、屏上没相近的）时为空 */
  options: FixOption[]
  /** 值不对时的实际值 */
  value?: Triage['value']
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

export const triageOf = (s: FixStepRec): Triage | undefined =>
  isObj(s.payload?.triage) ? (s.payload.triage as Triage) : undefined

/**
 * 候选 → 改这一步的 edits。target / obj 是步骤上的字段（不在 params 里），用 set 的 fields 改；
 * target 是部件写法 {obj, part}：候选就是那个控件本身，换成 {obj: ref}，原来的 part 不要了
 */
export function editsFor(id: string, field: string | undefined, c: TriageCandidate): EditOp[] {
  if (!c.ref || !id) return []
  const f = field || 'target'
  const value = f === 'target' ? { obj: c.ref } : c.ref
  return [{ op: 'set', id, fields: { [f]: value } }]
}

/** 第一个真失败的步骤（警告、被现场重试取代的不算）→ 改法；没有分诊结果时 undefined */
export function fixOf(steps: FixStepRec[] | undefined): GtFix | undefined {
  const bad = (steps ?? []).find((s) => s.status === 'failed' && !s.warn && !s.superseded && triageOf(s))
  if (!bad) return undefined
  const tr = triageOf(bad)!
  const id = bad.id ?? ''
  const options = (tr.candidates ?? [])
    .map((candidate) => ({ candidate, edits: editsFor(id, tr.field, candidate) }))
    .filter((o) => o.edits.length > 0)
  return {
    ...(id ? { at: id } : {}),
    category: tr.category,
    why: tr.why,
    next: tr.next,
    options,
    ...(tr.value ? { value: tr.value } : {}),
  }
}

/** 回给 Agent 的 fix：候选压成一行一个，edits 原样（能直接交给 action=edit） */
export function fixForAgent(f: GtFix | undefined) {
  if (!f) return undefined
  return {
    ...(f.at ? { at: f.at } : {}),
    category: f.category,
    ...(f.why ? { why: f.why } : {}),
    ...(f.next ? { next: f.next } : {}),
    ...(f.value ? { value: f.value } : {}),
    ...(f.options.length
      ? {
          candidates: f.options.map((o) => ({
            name: o.candidate.name,
            class: o.candidate.class,
            ...(o.candidate.text ? { text: o.candidate.text } : {}),
            diff: Array.isArray(o.candidate.diff) ? o.candidate.diff.join('；') : o.candidate.diff,
            ...(o.candidate.matches !== undefined ? { matches: o.candidate.matches } : {}),
            edits: o.edits,
          })),
        }
      : {}),
  }
}

/**
 * 时好时坏（全面审视 M4）：历史串（最新在前，p 通过、f 失败、k 时好时坏……）最近 10 次里既有过又有挂就算。
 * 只看结果，不核对是不是同一份脚本（改过脚本后的失败也算进去）：给人和 Agent 一个「先查稳定性」的提示，不改结论
 */
export function flakyOf(marks: string | undefined, last = 10): { runs: number; failed: number } | undefined {
  const recent = (marks ?? '').slice(0, last)
  const failed = [...recent].filter((m) => m === 'f' || m === 'k').length
  const passed = [...recent].filter((m) => m === 'p' || m === 'k').length
  if (!failed || !passed) return undefined
  return { runs: recent.replace(/[^pfk]/g, '').length, failed }
}
