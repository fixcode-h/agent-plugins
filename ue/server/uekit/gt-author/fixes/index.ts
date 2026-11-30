import { walk, type EditOp, type GtScript } from '../../../../shared/gt-script/index.ts'
import { fieldTypo } from './field-typo.ts'
import { pathOld } from './path-old.ts'
import { targetFlat } from './target-flat.ts'
import { titles } from './titles.ts'
import type { FixChange, Fixer, FixIssue } from './types.ts'
import { CHILD_SLOTS } from './util.ts'
import { varTypo } from './var-typo.ts'

/** 改法表：加一种改法就加一个文件、在这里注册一行 */
const table: Fixer[] = [pathOld, fieldTypo, varTypo, targetFlat, titles]

export function registerFixer(f: Fixer) {
  table.push(f)
}

/** 有改法的错误码（validate 回包里说明哪些能自动修） */
export const fixableCodes = () => new Set(table.flatMap((f) => f.codes))

/** 顶层不经 edit 的 doc 改的 */
const DOC_FIXED = new Set(['setup', 'steps', 'teardown', 'kind', 'schemaVersion'])

type Obj = Record<string, unknown>
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

function ownById(doc: GtScript) {
  const out = new Map<string, Obj>()
  let noId = 0
  walk(doc, (e) => {
    const step = e.step as Obj
    if (typeof step.id !== 'string') {
      noId++
      return
    }
    out.set(step.id, Object.fromEntries(Object.entries(step).filter(([k]) => !CHILD_SLOTS.has(k))))
  })
  return { out, noId }
}

/**
 * 原样和改后的比一遍，写成 edit 能直接套的改法：顶层一条 doc，每个改了的步骤一条 set（按 id，只带改了的字段，删掉的写 null）。
 * 和包 C 的失败候选（job / report 的 fix.edits）同一种 EditOp，Agent 一种读法
 */
export function editsBetween(orig: GtScript, next: GtScript): { edits: EditOp[]; noId: number } {
  const edits: EditOp[] = []
  const top: Obj = {}
  const a = orig as Obj
  const b = next as Obj
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)]))
    if (!DOC_FIXED.has(k) && !same(a[k], b[k])) top[k] = k in b ? b[k] : null
  if (Object.keys(top).length) edits.push({ op: 'doc', fields: top })
  const before = ownById(orig)
  const after = ownById(next)
  for (const [id, s1] of before.out) {
    const s2 = after.out.get(id)
    if (!s2 || same(s1, s2)) continue
    const fields: Obj = {}
    for (const k of new Set([...Object.keys(s1), ...Object.keys(s2)]))
      if (k !== 'id' && k !== 'action' && !same(s1[k], s2[k])) fields[k] = k in s2 ? s2[k] : null
    if (Object.keys(fields).length) edits.push({ op: 'set', id, fields })
  }
  return { edits, noId: before.noId }
}

export interface FixResult {
  doc: GtScript
  changes: FixChange[]
  edits: EditOp[]
  /** 改动落在没有 id 的步骤上：edit 套不了，用 validate fix=true */
  noId: number
}

/** 按校验结果逐条找改法；一条错误只用第一个改得了的改法，改不了的原样留给 Agent */
export function buildFixes(orig: GtScript, issues: FixIssue[]): FixResult | undefined {
  const doc = structuredClone(orig)
  const changes: FixChange[] = []
  for (const issue of issues)
    for (const f of table) {
      if (!f.codes.includes(issue.code)) continue
      const got = f.fix({ doc }, issue)
      if (got.length) {
        changes.push(...got)
        break
      }
    }
  if (!changes.length) return undefined
  const { edits, noId } = editsBetween(orig, doc)
  return { doc, changes, edits, noId }
}
