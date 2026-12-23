import type { ReactNode } from 'react'
import { getAt, pathStr, type GtScript, type GtStep } from '../../../../shared/gt-script/index.ts'
import { findStep } from '../gt-flow/bp/graph.ts'
import { Dices } from 'lucide-react'
import { h, t } from '../../../host.ts'
import { agentLookPrompt } from '../gt-author/agent-look-prompt.ts'
import { useGtAgentChat } from '../gt-author/useGtAgentChat.tsx'
import { useEditCtx } from '../gt-edit/ctx.ts'
import { evidenceOf } from '../GtEvidence.tsx'
import type { RunOutcome } from '../gt-run/outcome.tsx'
import type { GtStep as ReportStep } from '../gt-run/step-parts.tsx'
import { recordName } from './lookup.ts'
import { debugSession } from './session.ts'
import { VerdictBar, type Verdict } from './VerdictBar.tsx'

/** 报告的结论一句话（全面审视 U6）：失败写第一个失败的步骤和原因，被停 / 前置不满足写原因和该怎么办 */
export function verdictOf(x: {
  outcome: RunOutcome
  failed: number
  warned: number
  total: number
  firstBad?: ReportStep
  aborted?: string
  /** onFail: retry 一共重做了几次（GameTest 2.21.0） */
  retried?: number
  doc?: GtScript
}): Verdict {
  const meta = [
    t('共 {n} 步', { n: x.total }),
    !!x.retried && t('重试过 {n} 次', { n: x.retried }),
    x.warned > 0 && t('{n} 条警告', { n: x.warned }),
  ]
    .filter(Boolean)
    .join(' · ')
  if (x.outcome === 'aborted')
    return {
      outcome: 'aborted',
      title: t('游戏中途被停止：测试没跑完'),
      detail: [x.aborted, t('不代表脚本有错：直接重跑，预备段会自动重开游戏')].filter(Boolean).join(' · '),
      meta,
    }
  if (x.outcome === 'cancelled')
    return {
      outcome: 'cancelled',
      title: t('已停止'),
      detail: [x.aborted, t('不算失败，不会自动重跑')].filter(Boolean).join(' · '),
      meta,
    }
  if (x.outcome === 'flaky')
    return {
      outcome: 'flaky',
      title: t('时好时坏：第一次失败，原样重跑才通过'),
      detail: t('不算通过：先修等待条件、动画、加载这类不稳定。第一次失败的报告在「历史」里'),
      meta,
    }
  if (x.outcome === 'blocked')
    return {
      outcome: 'blocked',
      title: x.firstBad
        ? t('前置不满足：「{s}」没通过', { s: recordName(x.doc, x.firstBad) })
        : t('前置不满足：测试没开始'),
      detail: [x.firstBad?.message, t('先补上前置（配置、资源、环境）再跑，不要改测试脚本')]
        .filter(Boolean)
        .join(' · '),
      meta,
    }
  if (x.outcome === 'failed' && x.firstBad)
    return {
      outcome: 'failed',
      title:
        x.failed > 1
          ? t('「{s}」等 {n} 步失败', { s: recordName(x.doc, x.firstBad), n: x.failed })
          : t('「{s}」失败', { s: recordName(x.doc, x.firstBad) }),
      detail: x.firstBad.message,
      meta,
    }
  return { outcome: x.outcome, title: x.failed ? t('{n} 步失败', { n: x.failed }) : t('全部通过'), meta }
}

/** 编辑页报告顶上的结论条：失败和前置不满足时给「让 Agent 看」（交给游戏测试角色，带第一个失败步骤的证据） */
export function ReportVerdict({
  v,
  firstBad,
  doc,
  onRerun,
  actions,
  seed,
}: {
  v: Verdict
  firstBad?: ReportStep
  doc?: GtScript
  onRerun?: () => void
  /** 结论条上别的按钮（套用推荐的候选并从这步跑） */
  actions?: ReactNode
  /** 这次按时间生成的随机种子（GameTest 2.13.0）：给「用同一种子重跑」 */
  seed?: number
}) {
  const { ui } = h()
  const ctx = useEditCtx()
  const agent = useGtAgentChat()
  // 脚本里这一步的原文（按 id 找），给 Agent 看写的是什么
  const at = firstBad?.id && doc ? findStep(doc, (st) => st.id === firstBad.id) : undefined
  const def = at && doc ? (getAt(doc, at) as GtStep | undefined) : undefined
  const onAgent =
    firstBad && ctx.path
      ? () =>
          void agent.start(
            agentLookPrompt({
              scenario: { name: doc?.name ?? ctx.path ?? '', relativePath: ctx.path ?? '' },
              root: ctx.root,
              index: firstBad.index,
              path: firstBad.path ?? (at ? pathStr(at) : undefined),
              def: (def as Record<string, unknown> | undefined) ?? { action: firstBad.action, id: firstBad.id },
              action: firstBad.action,
              message: firstBad.message,
              payload: firstBad.payload,
              evidence: evidenceOf(firstBad.payload),
            }),
          )
      : undefined
  const run = debugSession()?.run
  const seedBtn =
    seed !== undefined && onRerun && run ? (
      <ui.Button
        size="sm"
        variant="secondary"
        title={t('用这次的随机种子 {s} 再跑一次，随机出来的结果和这次一样', { s: seed })}
        onClick={() => run({ seed })}
      >
        <Dices className="ue:h-3.5 ue:w-3.5" />
        {t('用同一种子重跑')}
      </ui.Button>
    ) : undefined
  return (
    <VerdictBar
      v={v}
      onRerun={onRerun}
      onAgent={onAgent}
      actions={
        seedBtn && actions ? (
          <>
            {actions}
            {seedBtn}
          </>
        ) : (
          (seedBtn ?? actions)
        )
      }
    />
  )
}
