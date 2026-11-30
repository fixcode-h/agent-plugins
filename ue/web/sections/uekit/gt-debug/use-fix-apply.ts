import { useEffect, useState } from 'react'
import { applyEditOps } from '../../../../shared/gt-script/edit-ops.ts'
import type { GtScript } from '../../../../shared/gt-script/index.ts'
import { h, t } from '../../../host.ts'
import type { ApplyFix } from './FixCandidates.tsx'
import type { DebugRunOpts } from './session.ts'

/**
 * 报告里「套用候选」（全面审视 A1）：按 edits 改编辑页里的脚本（和 Agent 的 action=edit 同一份改法），
 * 给了 from 就在改完之后从这一步开跑。开跑要等这次改动进了编辑页的状态（下一次渲染），开跑前会先存盘，
 * 所以不在同一个回调里直接 run（那时拿到的还是改之前的脚本）
 */
export function useFixApply(
  doc: GtScript | undefined,
  apply: (d: GtScript, what?: string) => boolean,
  run: ((o: DebugRunOpts) => void) | undefined,
): ApplyFix | undefined {
  const [pending, setPending] = useState<string>()
  useEffect(() => {
    if (!pending) return
    setPending(undefined)
    run?.({ from: pending })
    // 只在改动落进 doc 之后跑一次；run 每次渲染都是新函数
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [pending, doc])
  if (!doc) return undefined
  return (edits, from) => {
    const r = applyEditOps(doc, edits)
    if ('error' in r) return h().toast.error(r.error)
    if (!apply(r.doc, t('套用候选'))) return
    if (from && run) setPending(from)
  }
}
