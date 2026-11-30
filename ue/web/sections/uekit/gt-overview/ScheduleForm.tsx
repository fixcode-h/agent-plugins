import { useEffect, useState } from 'react'
import { op } from '../../../api.ts'
import { h, t } from '../../../host.ts'
import { batchTags } from '../gt-batch.ts'
import type { Scenario } from '../GtMenus.tsx'

/** 计划里交给 Agent 的话（到点执行只看它）：开编辑器、跑这批、等完、汇总；只报告不修 */
export function regressionPrompt(tag: string): string {
  const what = tag ? `场景标签「${tag}」的全部脚本` : '场景根里的全部脚本'
  const run = tag
    ? `ue_gametest action=run tag=${tag} name="定时回归 ${tag}"`
    : 'ue_gametest action=look what=scenarios 列出全部场景，再 ue_gametest action=run scenarios=[全部路径] name="定时回归 全部"'
  return [
    `定时回归（GameTest）：跑${what}，汇总结果。`,
    '1. 先 ue_status 看编辑器开没开；没开就 ue_editor action=start_editor，再 action=wait_ready 等它可用。等不到就如实报告卡在哪，不要反复重启。',
    `2. ${run}。`,
    '3. 反复 ue_gametest action=job 等到整批跑完（工具里每次会等一会儿，不用自己 sleep）。',
    '4. 汇总：通过 / 失败 / 前置不满足 / 游戏被停止各几个；失败的逐个列出脚本、第几步、原因（job 里 batch.items 的 message），上一轮通过这一轮失败的排最前（look what=history 看各脚本最近结果）。',
    '5. 只报告，不改脚本、不改游戏代码；失败的脚本不要单独重跑凑通过。',
  ].join('\n')
}

/**
 * 面板「计划」的一种内容：跑 GameTest 回归集（GameTest 全面审视 M1，用户定 Q1：编辑器没开先开）。
 * 选 tag（或全部脚本），表单把它写成到点交给 Agent 的话；不另做调度，到点由面板新建对话执行
 */
export function GtScheduleForm({
  projectId,
  config,
  onChange,
}: {
  projectId: string
  config: Record<string, unknown>
  onChange: (next: { config: Record<string, unknown>; prompt: string; name?: string }) => void
}) {
  const { ui } = h()
  const [tags, setTags] = useState<[string, number][]>()
  const [error, setError] = useState('')
  const tag = typeof config.tag === 'string' ? config.tag : ''

  useEffect(() => {
    // 场景列表从磁盘读：编辑计划时编辑器多半没开
    op<{ scenarios: Scenario[] }>(projectId, 'gt.scenarios', { limit: 1000, disk: true }).then(
      (r) => setTags(batchTags(r.scenarios)),
      (e: Error) => setError(e.message),
    )
  }, [projectId])

  // 新选上这个内容时（还没有 prompt）就按当前 tag 填一次，用户不点也能保存
  useEffect(() => {
    if (!tags) return
    const pick = tag && tags.some(([x]) => x === tag) ? tag : (tags.find(([x]) => x === 'regression')?.[0] ?? '')
    onChange({ config: { tag: pick }, prompt: regressionPrompt(pick), name: t('GameTest 回归 {t}', { t: pick || t('全部') }) })
    // 只在列表到了时补一次
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [tags])

  if (!projectId) return <p className="ue:text-footnote ue:text-warning">{t('先在下面「在哪跑」选一个 UE 项目')}</p>
  return (
    <div className="ue:flex ue:flex-col ue:gap-1.5">
      <span className="ue:text-body ue:font-medium">{t('跑哪些脚本')}</span>
      <ui.Select
        aria-label={t('跑哪些脚本')}
        value={tag}
        options={[
          { value: '', label: t('全部脚本') },
          ...(tags ?? []).map(([x, n]) => ({ value: x, label: t('标签 {t}（{n} 个）', { t: x, n }) })),
        ]}
        onChange={(e: { target: { value: string } }) =>
          onChange({
            config: { tag: e.target.value },
            prompt: regressionPrompt(e.target.value),
            name: t('GameTest 回归 {t}', { t: e.target.value || t('全部') }),
          })
        }
      />
      <span className="ue:text-caption ue:text-subtle">
        {error ||
          t('到点后新建对话：编辑器没开先开，跑完汇总通过、失败和新坏的；只报告，不改脚本。结果也会进 GameTest 页的「总览」。')}
      </span>
    </div>
  )
}
