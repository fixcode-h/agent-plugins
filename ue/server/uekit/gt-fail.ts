import { readFile } from 'node:fs/promises'
import type { OpCtx } from '../ops.ts'
import { findPath, getAt, type GtScript, type GtStep } from '../../shared/gt-script/index.ts'
import { fixForAgent, fixOf, flakyOf, type FixStepRec } from '../../shared/gt-run/fix.ts'
import { scenarioRoot } from './gt-disk.ts'
import { scenarioFile } from './gt-paths.ts'

/**
 * GameTest 失败后的处理（全面审视包 C，GameTest 2.13.0）：
 * - 停在失败上（pauseOnFail）时 resume：读场景文件里这一步现在的写法，让 GameTest 在现场重做这一步（gt.debug retry），
 *   Agent 改完文件不用从头跑、不用重开游戏；
 * - job / report 回包补 fix（屏上候选转成的 edits）和时好时坏的提示。
 */
type Op = (name: string, args?: Record<string, unknown>, timeout?: number) => Promise<Record<string, unknown>>
type Rec = Record<string, unknown>

/** 停在失败上：gt.debug state 的 failure（GameTest 2.13.0 起有）；没停在失败上为 undefined */
export async function pendingFailure(op: Op): Promise<{ at: string; message?: string } | undefined> {
  const st = await op('gt.debug', { action: 'state' }, 5000).catch(() => undefined)
  const f = st?.failure as { at?: string; message?: string } | undefined
  return f?.at ? { at: f.at, message: f.message } : undefined
}

/** 场景文件里这一步现在的写法（按 id 找）；文件读不到、没这一步时 undefined */
async function stepOnDisk(ctx: OpCtx, rel: string, id: string): Promise<GtStep | undefined> {
  const root = await scenarioRoot(ctx.project.root)
  const f = scenarioFile(ctx.project.root, root, /\.json$/i.test(rel) ? rel : `${rel}.json`)
  const text = await readFile(f.abs, 'utf8').catch(() => undefined)
  if (text === undefined) return undefined
  try {
    const doc = JSON.parse(text.replace(/^﻿/, '')) as GtScript
    const p = findPath(doc, id)
    return p ? (getAt(doc, p) as GtStep) : undefined
  } catch {
    return undefined
  }
}

/**
 * 停在失败上时接着跑：retry（默认）按场景文件里这一步现在的写法在现场重做；retry=false 不重做，按原来的失败往下走（收尾段照跑）。
 * 不在失败上时返回 undefined，交回原来的 resume（停在 to / through / 断点上）
 */
export async function resumeFailed(op: Op, ctx: OpCtx, a: Rec, scenario: string) {
  const fail = await pendingFailure(op)
  if (!fail) return undefined
  if (a.retry === false) {
    await op('gt.debug', { action: 'resume' })
    return { resumed: true, retried: false, hint: '按原来的失败往下走（收尾段照跑）：action=job 等结论' }
  }
  const step = scenario ? await stepOnDisk(ctx, scenario, fail.at) : undefined
  const r = await op('gt.debug', { action: 'retry', ...(step ? { step } : {}) })
  return {
    ...r,
    retried: fail.at,
    ...(step ? {} : { note: '场景文件里没找到这一步，按原写法重做' }),
    hint: '在现场重做了这一步（前面的步骤不重跑）：action=job 等结果。这次能过只说明改法对，最后要从头整份再跑一次才算结论',
  }
}

/** 停在失败上时的提示：替换 waitJob 的「停在 to / through」那句 */
export function pausedOnFailHint(at: string, message?: string) {
  return (
    `步骤 ${at} 失败，现场停住了（pauseOnFail）${message ? `：${message}` : ''}。看 fix（失败类别、屏上候选和能直接用的 edits）：` +
    '用 action=edit 改好场景文件里这一步，再 action=run resume=true scenario=同一个文件 在现场重做这一步（不重跑前面、不重开游戏）；' +
    '不改就 action=run resume=true retry=false 让它按失败收尾'
  )
}

/** job / report 回包补 fix（第一个失败步骤的分诊）和时好时坏的结论说明 */
export async function withFailInfo(op: Op, r: Rec): Promise<Rec> {
  const fix = fixForAgent(fixOf(r.steps as FixStepRec[] | undefined))
  let out: Rec = fix ? { ...r, fix } : r
  if (r.outcome === 'flaky')
    out = {
      ...out,
      next: `时好时坏：第一次失败（${String(r.firstRunId ?? '')}），原样重跑才通过。不算通过：看第一次的报告，修等待条件、动画、加载这类不稳定，再从头跑`,
    }
  else if (Array.isArray(r.patched) && r.patched.length && r.busy !== true)
    out = {
      ...out,
      next: `这次在现场改过 ${r.patched.join('、')} 才过：只说明改法对。改好场景文件后从头整份再跑一次，才算这份脚本的结论`,
    }
  // 失败的场景：最近 10 次里有过有挂时提示先查稳定性（只看结果，不核对是不是同一份脚本）
  const scenario = typeof r.scenario === 'string' ? r.scenario : ''
  if (scenario && r.busy !== true && (r.outcome === 'failed' || r.outcome === 'flaky')) {
    const hist = await op('gt.history', {}, 5000).catch(() => undefined)
    const marks = (hist?.scenarios as Record<string, string> | undefined)?.[scenario]
    const fl = flakyOf(marks)
    if (fl) out = { ...out, flakyHistory: `最近 ${fl.runs} 次失败 ${fl.failed} 次：可能是不稳定，不一定是这次改出来的` }
  }
  return out
}
