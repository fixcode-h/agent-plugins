import { readFile } from 'node:fs/promises'
import type { OpCtx } from '../../ops.ts'
import { applyEditOps } from '../../../shared/gt-script/edit-ops.ts'
import { serialize, tidyScript } from '../../../shared/gt-script/script.ts'
import type { GtScript } from '../../../shared/gt-script/types.ts'
import { p4EditFiles } from '../../p4-checkout.ts'
import { expandScriptText } from '../gt-expand/registry.ts'
import { scenarioAction } from '../gt-files.ts'
import { scenarioRoot } from '../gt-disk.ts'
import { scenarioFile } from '../gt-paths.ts'
import { gtValidate, type Op } from './tool-actions.ts'

/**
 * ue_gametest action=edit（碰杯复盘 U4）：按步骤 id 改场景文件——插入、换掉、改参数、删、挪，改完先校验，有错就不写。
 * 那次 Agent 为改一个参数整份重写场景 9 次，两次写丢了别人的步骤，写完也没校验就跑，红了才发现拼错字段。
 * 写盘走 GameTest 页存盘同一条路（scenarioAction save：展开 GM、检查期间有没有人改过），P4 先签出。
 */
type A = Record<string, unknown>

/** 校验的错误最多回几条：够 Agent 改，不撑爆返回 */
const MAX_ISSUES = 12

export async function gtEdit(op: Op, a: A, ctx: OpCtx) {
  const rel0 = typeof a.scenario === 'string' ? a.scenario : ''
  if (!rel0) return { error: 'edit 要给 scenario（相对场景根）和 edits' }
  const rel = /\.json$/i.test(rel0) ? rel0 : `${rel0}.json`
  const root = await scenarioRoot(ctx.project.root)
  const f = scenarioFile(ctx.project.root, root, rel)
  const text = await readFile(f.abs, 'utf8').then(
    (x) => x.replace(/^﻿/, ''),
    () => undefined,
  )
  if (text === undefined) return { error: `场景文件不存在：${f.rel}（新建场景直接写文件，再用 edit 改）` }
  let doc: GtScript
  try {
    doc = JSON.parse(text) as GtScript
  } catch (e) {
    return { error: `${f.rel} 不是合法的 JSON：${(e as Error).message}` }
  }
  const r = applyEditOps(doc, a.edits)
  if ('error' in r) return { error: r.error, saved: false }
  const next = tidyScript(r.doc)
  const v = (await gtValidate(op, { script: next }, ctx)) as A
  const errors = Array.isArray(v.errors) ? v.errors : []
  const warnings = Array.isArray(v.warnings) ? v.warnings.slice(0, MAX_ISSUES) : []
  if (errors.length)
    return {
      saved: false,
      error: '改完校验不通过，没有写入：按 errors 改 edits 再调一次',
      errors: errors.slice(0, MAX_ISSUES),
      ...(warnings.length ? { warnings } : {}),
    }
  // P4 签出失败不挡写入（文件不在库里、没装 p4 都是正常的），写不进去时 save 自己会报
  await p4EditFiles(ctx.project.root, [f.abs]).catch(() => undefined)
  await scenarioAction(
    ctx.project.root,
    { root, path: f.rel, action: 'save', text: serialize(next), expectText: text },
    (t) => expandScriptText(ctx.project, t),
  )
  return {
    saved: f.rel,
    changed: r.changed,
    ...(v.offline ? { offline: true } : {}),
    ...(warnings.length ? { warnings } : {}),
  }
}
