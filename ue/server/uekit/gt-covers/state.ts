import type { CoverHit } from './find.ts'

/**
 * 每个对话「改到了哪些被回归脚本覆盖的文件、跑过没有」（碰杯 SHIPPING 宏对话复盘 V5/V7/V8）：
 * 改文件的钩子记下待跑的脚本，ue_lua 手搓前提醒一次，跑通过覆盖脚本后清掉，结束这一轮前没跑过拦一次。
 * 只在内存里：面板重启后丢了就当没改过，宁可少提醒也不误拦
 */

export interface Pending {
  projectId: string
  /** 第一次改到覆盖文件的时间：之后通过的运行才算 */
  at: number
  files: Set<string>
  /** 脚本（相对场景根）→ 命中信息 */
  scenarios: Map<string, CoverHit>
  /** 已经在改文件后提示过的脚本：同一份不重复提示 */
  told: Set<string>
  luaReminded?: boolean
  /** 已经让 Agent 调一次 ue_gametest run 去弹卡问用户要不要跑（每个对话只问一次：又改了覆盖文件也不再问，用户 2026-12-09 嫌问得太勤） */
  asked?: boolean
}

const pending = new Map<string, Pending>() // 模块状态：对话 id → 待跑，丢了只是少提醒
const passes = new Map<string, Map<string, number>>() // 模块状态：项目 id → 脚本 → 最近一次通过的时间

const key = (s: string) => s.replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase()

/** 记下这次改到的覆盖文件，返回这次新出现、还没提示过的脚本 */
export function notePending(taskId: string, projectId: string, hits: CoverHit[]): CoverHit[] {
  if (!hits.length) return []
  let p = pending.get(taskId)
  if (!p) {
    p = { projectId, at: Date.now(), files: new Set(), scenarios: new Map(), told: new Set() }
    pending.set(taskId, p)
  }
  // 又改了一轮：前面的「跑过了」作废，从这次改动起重新算
  p.at = Date.now()
  const fresh: CoverHit[] = []
  for (const h of hits) {
    for (const f of h.files) p.files.add(f)
    p.scenarios.set(key(h.scenario), h)
    if (!p.told.has(key(h.scenario))) {
      p.told.add(key(h.scenario))
      fresh.push(h)
    }
  }
  return fresh
}

/** 跑完一份脚本（job / report 有结论时）：通过的记下时间 */
export function notePass(projectId: string, scenario: string, passed: boolean) {
  if (!scenario) return
  let m = passes.get(projectId)
  if (!m) passes.set(projectId, (m = new Map()))
  if (passed) m.set(key(scenario), Date.now())
  else m.delete(key(scenario))
}

/** 这个对话改完之后有没有跑通过一份覆盖脚本：有就清掉待跑 */
export function settled(taskId: string): boolean {
  const p = pending.get(taskId)
  if (!p) return true
  const m = passes.get(p.projectId)
  const ok = [...p.scenarios.keys()].some((s) => (m?.get(s) ?? 0) >= p.at)
  if (ok) pending.delete(taskId)
  return ok
}

export const pendingOf = (taskId: string) => pending.get(taskId)

/**
 * 子对话的评审走到哪了（面板钩子输入 HookInput.review，见面板 shared/review/status.ts）：每次钩子来都记下最新的，
 * 工具里（self-test-gate.ts 的授权卡）按它换卡片标题。旧面板不给，记不到就是 undefined
 */
export type ReviewState = 'none' | 'pending' | 'settled'
const reviews = new Map<string, ReviewState>() // 模块状态：对话 id → 评审进度，丢了只是卡片标题少一句

export function noteReview(taskId: string, review: ReviewState | undefined) {
  if (!review) return
  reviews.delete(taskId)
  reviews.set(taskId, review)
  if (reviews.size > 500) reviews.delete(reviews.keys().next().value as string)
}

export const reviewOf = (taskId: string) => reviews.get(taskId)

/** 单测用 */
export function resetCoversState() {
  pending.clear()
  passes.clear()
  reviews.clear()
}
