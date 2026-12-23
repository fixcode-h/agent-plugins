/**
 * job / report 交给 Agent 前收紧（碰杯 SHIPPING 宏对话复盘 V10/V11，2026-12-01）：
 * 那次 report 里 p_obj 循环跑了 180 轮、每轮一行，回包超长按列表截了头，真正失败的那几步被截掉，Agent 只看到一堆 passed 就去猜原因。
 * 现在：结论字段和失败步骤（failures）放最前面；循环里同一步连续通过的轮次折成一行（iter: "0–179"、count）；
 * 通过的步骤去掉 payload（截图坐标、变量快照这些只在失败时有用，报告文件里都还在）
 */

type Rec = Record<string, unknown>

/** 排在最前面的结论字段：截短从后面的列表截，这些永远在 */
const HEAD = [
  'error',
  'message',
  'succeeded',
  'outcome',
  'status',
  'busy',
  'paused',
  'pausedOnFail',
  'scenario',
  'name',
  'runId',
  'next',
  'hint',
  'fix',
  'blockedStep',
  'blockedReason',
  'abortedReason',
  'cancelled',
  'retried',
  'reportError',
  'flakyHistory',
]

const FAILURES_MAX = 5
const MSG_MAX = 600

const isFail = (s: Rec) => s.status === 'failed' || s.status === 'error' || s.status === 'timeout'
const keyOf = (s: Rec) => `${String(s.path ?? s.id ?? '')}|${String(s.action ?? '')}|${String(s.status ?? '')}`

const clipMsg = (m: unknown) => (typeof m === 'string' && m.length > MSG_MAX ? `${m.slice(0, MSG_MAX)}…` : m)

/** 循环里同一步连续同状态的轮次折成一行；失败的、警告的不折 */
export function foldIters(steps: Rec[]): Rec[] {
  const out: Rec[] = []
  for (const s of steps) {
    const last = out[out.length - 1]
    const foldable = typeof s.iter === 'number' && !isFail(s) && s.warn !== true
    if (
      foldable &&
      last &&
      last._fold !== undefined &&
      keyOf(last) === keyOf(s) &&
      typeof last._last === 'number' &&
      (s.iter as number) === last._last + 1
    ) {
      last._last = s.iter
      last.count = (last.count as number) + 1
      last.message = s.message
      continue
    }
    out.push(foldable ? { ...s, _fold: s.iter, _last: s.iter, count: 1 } : s)
  }
  return out.map((s) => {
    if (s._fold === undefined) return s
    const { _fold, _last, ...rest } = s
    return s.count === 1 ? { ...rest, count: undefined } : { ...rest, iter: `${String(_fold)}–${String(_last)}` }
  })
}

/** 通过的步骤去掉 payload，消息截短；失败、警告的原样留着 */
function slim(s: Rec): Rec {
  if (isFail(s) || s.warn === true) return s
  const { payload: _p, ...rest } = s
  return { ...rest, message: clipMsg(rest.message) }
}

export function compactRun(r: Rec): Rec {
  const steps = Array.isArray(r.steps)
    ? (r.steps as unknown[]).filter((x): x is Rec => !!x && typeof x === 'object')
    : undefined
  const head: Rec = {}
  for (const k of HEAD) if (r[k] !== undefined) head[k] = r[k]
  const failures = steps?.filter((s) => isFail(s) && s.superseded !== true) ?? []
  if (failures.length)
    head.failures = failures.slice(0, FAILURES_MAX).map((s) => ({
      ...(s.id !== undefined ? { id: s.id } : {}),
      ...(s.path !== undefined ? { path: s.path } : {}),
      action: s.action,
      ...(s.iter !== undefined ? { iter: s.iter } : {}),
      status: s.status,
      message: clipMsg(s.message),
      ...(s.payload !== undefined ? { payload: s.payload } : {}),
    }))
  const rest: Rec = {}
  for (const [k, v] of Object.entries(r)) if (!HEAD.includes(k) && k !== 'steps') rest[k] = v
  const folded = steps ? foldIters(steps).map(slim) : undefined
  // count 为 undefined 的键 JSON 里自然不出现
  return { ...head, ...rest, ...(folded ? { steps: folded } : {}) }
}
