import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { globMatch, normPath } from '@panel/shared/text-match/index'
import { slash, walkJson } from '../gt-library/files.ts'

/**
 * 回归脚本覆盖了哪些代码（碰杯 SHIPPING 宏对话复盘 V5，2026-12-01）：脚本顶层 `covers` 写相对项目根的路径通配，
 * 改到这些文件时面板提示 Agent 跑这份脚本验证，而不是用 ue_lua 手搓。GameTest C++ 不认这个字段（顶层未知字段忽略），
 * 只有面板这边读。没写 covers 的脚本按 tags 里的模块名猜（路径里有一段和它同名），猜中的标 by: 'tags'。
 */

export interface CoverHit {
  /** 相对场景根 */
  scenario: string
  name?: string
  by: 'covers' | 'tags'
  /** 命中的那条通配或标签 */
  match: string
  /** 命中的改动文件（相对项目根） */
  files: string[]
}

interface Entry {
  scenario: string
  name?: string
  covers: string[]
  tags: string[]
}

/** 带这些标签的是示例 / 教程脚本（UE 插件自带的 ForgeSample 等）：演示写法用的，不是项目的回归脚本，不算覆盖任何代码 */
const SAMPLE_TAGS = new Set(['sample', 'samples', 'example', 'demo', 'tutorial'])

/** 这些标签不是模块名：分类用的，按它猜会把整个项目都算进去 */
const TAG_STOP = new Set(['regression', 'common', 'agent', 'smoke', 'ui', 'test', 'tests', 'wip', 'lib', 'library'])

const strs = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && !!x.trim()) : [])

/** 场景根的脚本清单缓存：改一次文件就走一遍场景根太贵，30 秒内复用（脚本新加了 covers 最多晚 30 秒生效） */
const CACHE_MS = 30_000
const cache = new Map<string, { at: number; list: Promise<Entry[]> }>() // 模块状态：缓存，丢了重读

async function readEntries(rootAbs: string): Promise<Entry[]> {
  const out: Entry[] = []
  for (const abs of await walkJson(rootAbs)) {
    if (/^_/.test(path.basename(abs))) continue
    const doc = await readFile(abs, 'utf8')
      .then((s) => JSON.parse(s.replace(/^﻿/, '')) as Record<string, unknown>)
      .catch(() => undefined)
    // 只认场景脚本（有 steps）：公共库、设置文件不算
    if (!doc || typeof doc !== 'object' || !Array.isArray(doc.steps)) continue
    const rawTags = strs(doc.tags)
    if (rawTags.some((t) => SAMPLE_TAGS.has(t.toLowerCase()))) continue
    const covers = strs(doc.covers)
    const tags = rawTags.filter((t) => !TAG_STOP.has(t.toLowerCase()) && t.length >= 2)
    if (!covers.length && !tags.length) continue
    out.push({
      scenario: slash(path.relative(rootAbs, abs)),
      ...(typeof doc.name === 'string' && doc.name ? { name: doc.name } : {}),
      covers,
      tags,
    })
  }
  return out
}

function entries(rootAbs: string) {
  const hit = cache.get(rootAbs)
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.list
  const list = readEntries(rootAbs)
  cache.set(rootAbs, { at: Date.now(), list })
  return list
}

/** 单测、改完脚本后马上要新结果时用 */
export const clearCoversCache = () => cache.clear()

/** 改动文件统一成相对项目根的写法；出了项目的保持原样（通配多半是 ** 开头，照样能配上） */
export function relToProject(projectRoot: string, file: string) {
  const abs = path.resolve(projectRoot, file)
  const r = path.relative(projectRoot, abs)
  return normPath(r && !r.startsWith('..') && !path.isAbsolute(r) ? r : slash(file))
}

/**
 * 改动文件 → 覆盖它们的回归脚本。场景根里的文件（脚本自己）不算改动。
 * 写了 covers 的只按 covers 认；没写的才按 tags 猜（路径某一段等于标签，不分大小写）
 */
export async function findCovers(projectRoot: string, scenarioRootAbs: string, changed: string[]): Promise<CoverHit[]> {
  const rootRel = relToProject(projectRoot, scenarioRootAbs).toLowerCase()
  const files = [...new Set(changed.map((f) => relToProject(projectRoot, f)))].filter(
    (f) => f && !(f.toLowerCase() === rootRel || f.toLowerCase().startsWith(rootRel + '/')),
  )
  if (!files.length) return []
  const hits: CoverHit[] = []
  for (const e of await entries(scenarioRootAbs)) {
    if (e.covers.length) {
      for (const g of e.covers) {
        const m = files.filter((f) => globMatch(g, f, { ignoreCase: true, dirPrefix: true }))
        if (m.length) {
          hits.push({ scenario: e.scenario, ...(e.name ? { name: e.name } : {}), by: 'covers', match: g, files: m })
          break
        }
      }
      continue
    }
    for (const t of e.tags) {
      const low = t.toLowerCase()
      const m = files.filter((f) => f.toLowerCase().split('/').includes(low))
      if (m.length) {
        hits.push({ scenario: e.scenario, ...(e.name ? { name: e.name } : {}), by: 'tags', match: t, files: m })
        break
      }
    }
  }
  // covers 写明的排前面：tags 只是猜
  return hits.sort((a, b) => (a.by === b.by ? a.scenario.localeCompare(b.scenario) : a.by === 'covers' ? -1 : 1))
}
