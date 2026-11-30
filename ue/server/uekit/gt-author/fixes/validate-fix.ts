import type { OpCtx } from '../../../ops.ts'
import { tidyScript, type GtScript } from '../../../../shared/gt-script/index.ts'
import { writeScenario } from '../edit.ts'
import type { Op } from '../tool-actions.ts'
import { validateOnce } from '../validate.ts'
import { buildFixes, type FixResult } from './index.ts'
import type { FixIssue } from './types.ts'

/**
 * validate 带修复草稿（设计稿 A2）：校验完把能机械改的错整理成 fix（edits + changes），
 * fix=true 时直接套上（场景文件写回、整份脚本回 script），再校验一次，回剩下的问题和改了什么（diff）。
 * 少一两轮「校验→看错→改→再校验」。
 */
type Obj = Record<string, unknown>

const issuesOf = (r: Obj): FixIssue[] =>
  [...((r.errors as FixIssue[] | undefined) ?? []), ...((r.warnings as FixIssue[] | undefined) ?? [])].filter(
    (x) => x && typeof x.code === 'string',
  )

/** 回给 Agent 的修复草稿：edits 能直接交给 action=edit；没有 id 的步骤套不了，提示用 fix=true */
function draft(fx: FixResult, scenario: boolean) {
  const unaddressed = fx.changes.some((c) => !c.id && !/^(objects|vars|params|identRules|closeRules)\b/.test(c.path))
  return {
    edits: fx.edits,
    changes: fx.changes,
    how: scenario
      ? '能机械改的错已写成 edits：action=edit 套上，或 validate fix=true 直接改文件。带 review 的改完再看一眼'
      : '能机械改的错已写成 edits；整份脚本用 validate fix=true 拿改好的 script。带 review 的改完再看一眼',
    ...(unaddressed && fx.noId ? { note: `有 ${fx.noId} 步没有 id，edit 套不到：用 fix=true` } : {}),
  }
}

export async function validateWithFixes(op: Op, a: Obj, ctx: OpCtx, online: boolean): Promise<Obj> {
  const first = await validateOnce(op, a, ctx, online)
  if (!first.doc || first.result.error) return first.result
  const fx = buildFixes(first.doc as GtScript, issuesOf(first.result))
  if (!fx) return first.result
  if (a.fix !== true) return { ...first.result, fix: draft(fx, !!first.file) }
  const next = tidyScript(fx.doc)
  if (first.file) {
    await writeScenario(ctx, first.file.root, first.file, first.file.text, next)
    const again = await validateOnce(op, { ...a, script: undefined }, ctx, online)
    return { ...again.result, fixed: fx.changes, saved: first.file.rel }
  }
  const again = await validateOnce(op, { ...a, script: next }, ctx, online)
  return { ...again.result, fixed: fx.changes, script: next }
}
