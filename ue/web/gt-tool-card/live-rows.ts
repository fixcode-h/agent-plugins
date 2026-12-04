import type { GtCurrentStep, GtJob } from '../sections/uekit/gt-run/types.ts'
import type { TreeRow } from '../sections/uekit/gt-rows/phases.ts'

/** 跑着的卡片（LivePhases）里按记录判断行状态的纯逻辑：不依赖 React，单测直接跑（live-rows.test.ts） */

type Step = GtJob['steps'][number]

const bad = (s?: Step) => s?.status === 'failed' && !s.warn

/** current 指的那一步是不是已经有记录（最后一条就是它）：失败后停住、through 停在跑完后 */
export function hasRecord(records: Step[], c?: GtCurrentStep) {
  const last = records.at(-1)
  if (!c || !last || last.block) return false
  const same = (a?: string[], b?: string[]) => (a ?? []).join('|') === (b ?? []).join('|')
  return (last.path ?? last.id) === (c.path ?? c.id) && same(last.calls, c.calls)
}

/** 占位行（块、调用还没收口）里有没有失败的：停住时块按里面的步骤汇总，有失败就标红叉 */
export function blockFailed(rows: TreeRow<Step>[], i: number) {
  const row = rows[i]
  if (row.step || row.pending) return false
  // 上一轮留下的失败（这一轮还没跑到）不算
  for (let j = i + 1; j < rows.length && rows[j].depth > row.depth; j++)
    if (!rows[j].stale && bad(rows[j].step)) return true
  return false
}
