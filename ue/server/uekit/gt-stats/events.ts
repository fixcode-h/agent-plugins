import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { GtAgentEvent } from '../../../shared/gt-stats/overview.ts'
import { c } from '../../util.ts'

/**
 * Agent 写测试的指标（GameTest 全面审视 A7）：ue_gametest 每次 validate / run / 跑出结论记一行，
 * 插件数据目录 gt-stats/<项目>.jsonl。只是统计，不进项目、不进版本管理；写不进去不影响工具本身
 */
const file = (project: string) => path.join(c().dataDir, 'gt-stats', `${encodeURIComponent(project)}.jsonl`)

/** 留多久、最多几条：总览只看最近 7 天的常错，「到第一次通过」要往前看，留 60 天够了 */
const KEEP_DAYS = 60
const MAX_EVENTS = 5000
const added = new Map<string, number>()

export async function readEvents(project: string): Promise<GtAgentEvent[]> {
  const txt = await readFile(file(project), 'utf8').catch(() => '')
  const cutoff = Date.now() - KEEP_DAYS * 86_400_000
  const out: GtAgentEvent[] = []
  for (const line of txt.split('\n')) {
    if (!line.trim()) continue
    try {
      const e = JSON.parse(line) as GtAgentEvent
      if (typeof e.at === 'number' && e.at >= cutoff) out.push(e)
    } catch {
      // 写到一半的行跳过
    }
  }
  return out
}

export async function addEvent(project: string, e: GtAgentEvent) {
  try {
    await mkdir(path.dirname(file(project)), { recursive: true })
    await appendFile(file(project), JSON.stringify(e) + '\n') // doc-write-ok: 统计在插件数据目录
    // 追加是常态；攒够一批再读一遍裁掉过期和超量的
    const n = (added.get(project) ?? 0) + 1
    added.set(project, n)
    if (n % 200 === 0) {
      const all = (await readEvents(project)).slice(-MAX_EVENTS)
      const text = all.map((x) => JSON.stringify(x)).join('\n') + (all.length ? '\n' : '')
      await writeFile(file(project), text) // doc-write-ok: 同上
    }
  } catch {
    // 统计写不进去不影响 Agent 调工具
  }
}
