import {
  findPath,
  getAt,
  parsePath,
  type GtGuard,
  type GtPath,
  type GtScript,
  type GtStep,
} from '../../../../shared/gt-script/index.ts'
import { faceOf, guardFace } from '../gt-flow/faces.tsx'

/** 推送和报告里的 key（步骤 id 或路径）→ 脚本里的这一步和它的样子；脚本改过、对不上时只给 key */
export function stepOfKey(doc: GtScript | undefined, key: string): { path?: GtPath; step?: GtStep } {
  if (!doc || !key) return {}
  const byId = findPath(doc, key)
  const path = byId ?? (key.includes('.') ? parsePath(key) : undefined)
  const step = path && (getAt(doc, path) as GtStep | undefined)
  return step && typeof step === 'object' && typeof step.action === 'string' ? { path, step } : {}
}

export function titleOfKey(doc: GtScript | undefined, key: string) {
  const { path, step } = stepOfKey(doc, key)
  if (!step) return { title: key, sub: '', path: undefined }
  const f = faceOf(step)
  return { title: f.title, sub: f.sub, path, icon: f.icon, tone: f.tone }
}

/**
 * 一步在运行记录、报告、按段 / 按时间里显示的名字（所有显示步骤的地方只用这一份）：
 * 1. 不在子脚本里、能对上打开的脚本的：用节点的标题（名称 → 按动作生成的「点击 …」「等事件 …」）；
 * 2. 对不上的（子脚本里的、GameTest 自动插的 _pie.setup.0）：用记录 / 推送里带的这一步的字段按同一套外观生成；
 * 3. 都没有时才用动作名，最后才是内部 id。内部 id 只放在 key 里给悬停看
 */
export interface StepNameSource {
  /** 步骤 id 或路径 */
  key: string
  /** 子脚本的调用链（GameTest 2.8.0）：有就不对到打开的脚本上（子脚本里的 id 可能和这里的重名） */
  calls?: string[]
  /** 这一步的字段：gt.flow 进入时带的 step（GameTest 2.15.2），或报告记录里的 action / target / title / note */
  step?: Record<string, unknown>
}

export function stepName(
  doc: GtScript | undefined,
  src: StepNameSource,
): { title: string; sub: string; path?: GtPath } {
  if (!src.calls?.length) {
    const own = titleOfKey(doc, src.key)
    if (own.path) return { title: own.title, sub: own.sub, path: own.path }
  }
  const s = src.step
  if (s && typeof s.action === 'string' && s.action) {
    const f = faceOf(s as GtStep)
    if (f.title) return { title: f.title, sub: f.sub }
  }
  return { title: src.key, sub: '' }
}

/** 报告里一条记录的名字：和运行记录同一份命名 */
export function recordName(
  doc: GtScript | undefined,
  s: { id?: string; path?: string; calls?: string[]; action: string; target?: unknown; title?: string; note?: string },
) {
  const step = { action: s.action, target: s.target, title: s.title, note: s.note }
  return stepName(doc, { key: String(s.id ?? s.path ?? ''), calls: s.calls, step }).title || s.action
}

/** 守护的名字：脚本里的、块上的都找；全局守护（_settings.json）脚本里没有，只给 id */
export function guardTitle(doc: GtScript | undefined, id: string) {
  const find = (list: unknown): GtGuard | undefined =>
    Array.isArray(list) ? (list as GtGuard[]).find((g) => g?.id === id) : undefined
  const g = find(doc?.guards)
  return g ? guardFace(g).when || id : id
}
