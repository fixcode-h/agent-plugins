import { mkdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import type { OpCtx } from '../../ops.ts'
import { applyEditOps } from '../../../shared/gt-script/edit-ops.ts'
import { scaffoldScript, type ScaffoldInput } from '../../../shared/gt-script/scaffold.ts'
import { serialize, tidyScript } from '../../../shared/gt-script/script.ts'
import type { GtScript } from '../../../shared/gt-script/types.ts'
import { p4EditFiles } from '../../p4-checkout.ts'
import { expandScriptText } from '../gt-expand/registry.ts'
import { scenarioAction } from '../gt-files.ts'
import { scenarioRoot } from '../gt-disk.ts'
import { scenarioFile } from '../gt-paths.ts'
import { readLibrary } from './library.ts'
import { gtValidate, type Op } from './tool-actions.ts'

/**
 * ue_gametest action=edit（碰杯复盘 U4）：按步骤 id 改场景文件——插入、换掉、改参数、删、挪，改完先校验，有错就不写。
 * 那次 Agent 为改一个参数整份重写场景 9 次，两次写丢了别人的步骤，写完也没校验就跑，红了才发现拼错字段。
 * 写盘走 GameTest 页存盘同一条路（scenarioAction save：展开 GM、检查期间有没有人改过），P4 先签出。
 */
type A = Record<string, unknown>

/** 校验的错误最多回几条：够 Agent 改，不撑爆返回 */
const MAX_ISSUES = 12

/**
 * 写回场景文件：走 GameTest 页存盘同一条路（展开 GM、检查期间有没有人改过），P4 先签出。
 * edit 和 validate fix=true 共用
 */
export async function writeScenario(
  ctx: OpCtx,
  root: string,
  f: { abs: string; rel: string },
  before: string,
  next: GtScript,
) {
  // P4 签出失败不挡写入（文件不在库里、没装 p4 都是正常的），写不进去时 save 自己会报
  await p4EditFiles(ctx.project.root, [f.abs]).catch(() => undefined)
  await scenarioAction(
    ctx.project.root,
    { root, path: f.rel, action: 'save', text: serialize(next), expectText: before },
    (t) => expandScriptText(ctx.project, t),
  )
}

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
  const ops = Array.isArray(a.edits) ? (a.edits as A[]) : []
  const scaffold = ops[0]?.op === 'scaffold' ? ops[0] : undefined
  let doc: GtScript
  if (scaffold) {
    // 骨架只建新场景：已有的场景不整份换掉（会冲掉别人的步骤）
    if (text !== undefined) return { error: `${f.rel} 已经有了：scaffold 只建新场景，已有的用 insert / set 改` }
    if (typeof scaffold.goal !== 'string' || !scaffold.goal.trim())
      return { error: 'scaffold 要给 goal：一句话说测什么（玩家做了什么之后应该看到什么）' }
    doc = scaffoldScript(scaffold as unknown as ScaffoldInput, await readLibrary(root))
  } else {
    if (text === undefined)
      return { error: `场景文件不存在：${f.rel}（新建用 edits=[{op: "scaffold", goal}] 生成三段骨架，或直接写文件）` }
    try {
      doc = JSON.parse(text) as GtScript
    } catch (e) {
      return { error: `${f.rel} 不是合法的 JSON：${(e as Error).message}` }
    }
  }
  const rest = scaffold ? ops.slice(1) : a.edits
  const r = Array.isArray(rest) && !rest.length ? { doc, changed: [] } : applyEditOps(doc, rest)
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
  if (text === undefined) await mkdir(path.dirname(f.abs), { recursive: true })
  await writeScenario(ctx, root, f, text ?? '', next)
  return {
    saved: f.rel,
    changed: r.changed,
    ...(scaffold
      ? {
          scaffold:
            '骨架已建：把 title 以「待填」开头的 mark 换成真实步骤（insert / replace），call 的 note 里写了要填的参数',
        }
      : {}),
    ...(v.offline ? { offline: true } : {}),
    ...(warnings.length ? { warnings } : {}),
  }
}
