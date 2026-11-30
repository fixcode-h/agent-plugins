import { listedSteps, phaseOf, PHASE_ORDER, type PhaseKey, type PhaseRecord } from '../gt-rows/phases.ts'

/** 一段上次跑得怎样：段起点胶囊上的小结（全面审视 U3，在原来的胶囊上扩展，不换样式） */
export interface PhaseSum {
  passed: number
  failed: number
  total: number
}

/** 上次运行叠到画布上的：每步通过 / 失败 / 跳过、用时，每段小结 */
export interface LastRunMarks {
  status: Record<string, 'ok' | 'fail' | 'skip'>
  ms: Record<string, number>
  phases: Partial<Record<PhaseKey, PhaseSum>>
}

type Rec = PhaseRecord & { id?: string; status: string; durationMs?: number; auto?: boolean }

const STATUS: Record<string, LastRunMarks['status'][string]> = {
  succeeded: 'ok',
  already: 'ok',
  failed: 'fail',
  skipped: 'skip',
}

/**
 * 从一次运行的报告算出画布要标的（全面审视 U3）：以前只把失败那步标红，通过的步骤和用时看不出来。
 * 子脚本里跑的步骤（带 calls）不标到本脚本同名的步骤上；段小结按报告的「列出来的步骤」数，和报告、卡片一致
 */
export function lastRunMarks(records: Rec[]): LastRunMarks {
  const out: LastRunMarks = { status: {}, ms: {}, phases: {} }
  for (const r of records) {
    if (r.calls?.length || typeof r.id !== 'string' || !r.id) continue
    const st = STATUS[r.status]
    if (!st) continue
    // 循环里同一步跑几轮：有一轮失败就算失败，用时取最后一轮
    if (out.status[r.id] !== 'fail') out.status[r.id] = st
    if (typeof r.durationMs === 'number') out.ms[r.id] = r.durationMs
  }
  const listed = listedSteps(records.filter((r) => !r.warn))
  for (const p of PHASE_ORDER) {
    const mine = listed.filter((r) => phaseOf(r) === p && !(r as Rec).auto)
    if (!mine.length) continue
    out.phases[p] = {
      total: mine.length,
      passed: mine.filter((r) => STATUS[(r as Rec).status] === 'ok').length,
      failed: mine.filter((r) => (r as Rec).status === 'failed').length,
    }
  }
  return out
}

/** 节点下面的用时：不到 1 秒写毫秒，否则一位小数的秒 */
export const msText = (ms: number) => (ms < 1000 ? `${Math.round(ms)}ms` : `${(ms / 1000).toFixed(1)}s`)
