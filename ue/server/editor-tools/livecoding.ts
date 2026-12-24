import { BridgeError } from '../instances.ts'
import { runOp, type OpCtx } from '../ops.ts'

/**
 * ue_editor action=livecoding：触发并等这一次编完再返回（面板 ADR 0067 第 5 节）。
 * 以前触发完就回 started，Agent 当成编好了接着验证，跑的还是旧代码（体检 RT-09）。
 * UELink 2.29 起每次触发有个序号 serial，等同一个序号编完，不会把上一次的结果当成这一次的；旧版照旧马上返回
 */
const WAIT_MS = 90000
const STEP_MS = 1000

interface Status {
  serial?: number
  phase?: string
  result?: string
  message?: string
  durationMs?: number
  output?: string[]
}

export async function runLiveCoding(ctx: OpCtx) {
  const at = { ...ctx, target: { instance: 'editor' as const } }
  const started = (await runOp(at, 'livecoding', {}, 120000)) as { serial?: number }
  if (typeof started.serial !== 'number')
    return {
      ...started,
      note: '这一版 UELink 只管触发、不等结果：编没编成看 ue_log（category=LogLiveCoding），编完之前跑的还是旧代码',
    }
  const end = Date.now() + WAIT_MS
  let st: Status = {}
  while (Date.now() < end) {
    await new Promise((r) => setTimeout(r, STEP_MS))
    // 打补丁那几秒编辑器主线程卡着，问不到就再等，不当失败
    const now = (await runOp(at, 'livecoding.status', {}, 30000).catch(() => undefined)) as Status | undefined
    if (!now) continue
    st = now
    if ((st.serial ?? 0) > started.serial) break
    if (st.serial === started.serial && st.phase === 'finished') return finished(st)
  }
  if ((st.serial ?? 0) > started.serial)
    return { serial: started.serial, note: '这次还没等到结果，又触发了新的一次 Live Coding：再调一次等最新的' }
  return {
    ...st,
    note: `等了 ${WAIT_MS / 1000} 秒还没编完，跑的还是旧代码：过一会儿看 ue_log（category=LogLiveCoding），不要重复触发`,
  }
}

function finished(st: Status) {
  if (st.result === 'failed')
    throw new BridgeError(
      `Live Coding 没编过，游戏里跑的还是旧代码${st.message ? `：${st.message}` : ''}\n${(st.output ?? []).slice(-30).join('\n')}`,
    )
  return st
}
