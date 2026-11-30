import { readFile } from 'node:fs/promises'
import path from 'node:path'
import {
  agentStats,
  buildLines,
  suggestions,
  totalsOf,
  type GtHistoryEntry,
  type GtOverview,
  type GtScenarioMeta,
} from '../../../shared/gt-stats/overview.ts'
import { coverageOf, type GtCoverage } from '../../../shared/gt-stats/coverage.ts'
import { offlineRows } from '../../catalog/classes.ts'
import { current as luaGmList } from '../../lua-gm/scan.ts'
import type { UeProject } from '../../types.ts'
import { historyAll, scenarioRoot, scenarios } from '../gt-disk.ts'
import { readEvents } from './events.ts'
import { t } from '../../util.ts'

/**
 * GameTest 页左栏「总览」（GameTest 全面审视 M1 / M4 / A7 / T2）：都从磁盘读，编辑器没开也能看。
 * 历史是 GameTest 写的 Saved/GameTest/history.json，Agent 指标是面板自己记的（events.ts），覆盖从场景文件和项目资源算。
 * 实时性：页面在 gt.job 推送里看到有 run 跑完时重新要一次，不轮询
 */
type Body = Record<string, unknown>

async function scenarioMeta(root: string): Promise<GtScenarioMeta[]> {
  const r = (await scenarios(root, { limit: 1000 })) as { scenarios: GtScenarioMeta[] }
  return r.scenarios.map((s) => ({ relativePath: s.relativePath, name: s.name, tags: s.tags ?? [] }))
}

export async function gtOverview(p: UeProject, b: Body): Promise<GtOverview & { suggest: GtOverview['agent']['top'] }> {
  const tag = typeof b.tag === 'string' && b.tag ? b.tag : undefined
  const [hist, meta, events] = await Promise.all([historyAll(p.root), scenarioMeta(p.root), readEvents(p.id)])
  const lines = buildLines(hist as Record<string, GtHistoryEntry[]>, meta, tag)
  const agent = agentStats(events, Date.now())
  return { lines, totals: totalsOf(lines), agent, suggest: suggestions(agent) }
}

/** 覆盖地图：跑过（history 里有记录）的脚本里引用的 WBP / GM，对照项目全部 WBP 蓝图类和 Lua GM 列表 */
export async function gtCoverage(p: UeProject): Promise<GtCoverage & { notes: string[] }> {
  const notes: string[] = []
  const [hist, scen] = await Promise.all([historyAll(p.root), scenarioRoot(p.root)])
  const ran = new Set(Object.keys(hist).map((k) => k.split('#')[0]))
  const docs = (
    await Promise.all(
      [...ran].map((rel) =>
        readFile(path.join(scen, rel), 'utf8')
          .then((txt) => JSON.parse(txt.replace(/^﻿/, '')) as unknown)
          .catch(() => undefined),
      ),
    )
  ).filter((d) => d !== undefined)
  const wbps = await offlineRows(p, false, false)
    .then((rows) => rows.filter((r) => r[2] === 'umg' && r[3] && /^WBP_/i.test(r[0])).map((r) => r[0]))
    .catch((e: Error) => {
      notes.push(t('WBP 列表读不了：{e}', { e: e.message }))
      return [] as string[]
    })
  const gms = await luaGmList(p)
    .then((s) => s.items.map((x) => x.name))
    .catch((e: Error) => {
      notes.push(t('GM 列表读不了：{e}', { e: e.message }))
      return [] as string[]
    })
  return { ...coverageOf(docs, wbps, gms), notes }
}
