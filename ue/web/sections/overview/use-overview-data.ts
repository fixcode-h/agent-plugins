import { useState } from 'react'
import type { HistoryItem } from '../../../server/types.ts'
import { op, pget, ppost, useAction, useLoad } from '../../api.ts'
import type { UeCtx } from '../../ctx.tsx'
import { h, t } from '../../host.ts'
import { undoItem } from '../../restore-result.ts'
import { fmtTime } from '../../ui.tsx'
import type { GtRunSummary } from '../uekit/gt-run/types.ts'
import { attentionItems } from './attention.ts'
import { upgradesOf, useExtStatus } from './ext-data.ts'

/**
 * 概览页和对话右栏「UE」页签共用的数据：操作记录、扩展可升级、最近一次 GameTest、「需要你处理」的条目、全部撤回。
 * 两处画法不同（整页两栏 / 窄栏折叠卡片），取数和拼条目只在这里一份
 */
export function useOverviewData(
  ue: Pick<UeCtx, 'project' | 'state' | 'badges' | 'go' | 'reloadBadges'>,
  toChat: (text: string) => void,
) {
  const { project, state, badges, go, reloadBadges } = ue
  const { toast } = h()
  const { busy, run } = useAction()
  const hist = useLoad(() => pget<{ items: HistoryItem[] }>(project.id, 'history'), [project.id], 5000)
  const ext = useExtStatus(project.id)
  const live = (state?.instances ?? []).filter((i) => i.kind !== 'background')
  const gtLoaded = live.some((i) => i.online && i.extensions?.some((x) => x.name === 'GameTest'))
  const gtInstalled = !!state?.extensions?.some((x) => x.name === 'GameTest')
  // 最近一次测试：编辑器没加载 GameTest（没开、正忙）时由面板读产物目录里的报告，UE 没运行也看得到
  const runs = useLoad(
    () =>
      gtInstalled || gtLoaded
        ? op<{ runs: GtRunSummary[] }>(project.id, 'gt.runs', gtLoaded ? {} : { disk: true }).then((r) => r.runs ?? [])
        : Promise.resolve([] as GtRunSummary[]),
    [project.id, gtLoaded, gtInstalled],
  )
  const [confirmAll, setConfirmAll] = useState(false)
  const reloadAll = () => {
    void hist.reload()
    reloadBadges()
  }
  const undoAll = () =>
    run('undo-all', async () => {
      setConfirmAll(false)
      const r = await ppost<{ done: number; failed: { summary: string; error: string }[] }>(project.id, 'undo/all')
      if (r.failed.length)
        toast.error(
          t('撤回了 {n} 处，{m} 处没撤回：{why}', {
            n: r.done,
            m: r.failed.length,
            why: r.failed.map((f) => `${f.summary}（${f.error}）`).join('；'),
          }),
        )
      else toast.success(t('撤回了 {n} 处修改', { n: r.done }))
      reloadAll()
    })
  const undoOne = (it: HistoryItem) => void run(it.id, () => undoItem(project.id, it.id).then(reloadAll))
  const upgrades = upgradesOf(state, ext.data?.items)
  // 最近一次测试：gt.runs 新的在前还是在后不确定，按开始时间挑
  const sortedRuns = [...(runs.data ?? [])].sort((a, b) =>
    String(b.startedAtUtc ?? '').localeCompare(String(a.startedAtUtc ?? '')),
  )
  const lastRun = sortedRuns[0]
  const items = attentionItems({
    state,
    badges,
    extra: badges?.overview,
    lastRun,
    upgrades,
    go,
    toChat,
    undoAll: () => setConfirmAll(true),
    fmt: fmtTime,
  })
  return {
    busy,
    hist,
    ext,
    runs: sortedRuns,
    reloadRuns: () => void runs.reload(),
    lastRun,
    live,
    upgrades,
    items,
    confirmAll,
    setConfirmAll,
    undoAll,
    undoOne,
    reloadAll,
  }
}
