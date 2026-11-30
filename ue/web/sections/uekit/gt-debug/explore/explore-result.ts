import { getAt, placeOf, type GtPath, type GtScript, type GtStep } from '../../../../../shared/gt-script/index.ts'

/**
 * 乱点冒烟（GameTest 动作 explore）回包里的 payload.explore：UEKit docs/game-test.md「乱点冒烟（explore）」一节。
 * 只列界面用到的字段，其余原样留在值树里
 */
export interface ExploreProblem {
  /** error / lua / ensure / hitch / stuck / world，监视器登记的名字，以后还会加 */
  kind: string
  message: string
  atClick: number
}

export interface ExploreMove {
  n: number
  back?: boolean
  label: string
  target?: unknown
}

export interface ExploreResult {
  seed?: number
  clicks: number
  distinct?: number
  backs?: number
  seconds?: number
  startCandidates?: number
  denied?: number
  endedBy?: string
  problems: ExploreProblem[]
  repro?: { moves: number; note?: string; steps: GtStep[] }
  trail?: ExploreMove[]
  watches?: string[]
  /** 完整记录（每一下）的相对路径 */
  file?: string
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

/** payload.explore → 结构；不是乱点的回包返回 undefined */
export function exploreOf(payload: unknown): ExploreResult | undefined {
  const e = isObj(payload) ? payload.explore : undefined
  if (!isObj(e) || typeof e.clicks !== 'number') return undefined
  const problems = Array.isArray(e.problems) ? e.problems.filter(isObj) : []
  return {
    ...(e as unknown as ExploreResult),
    problems: problems.map((p) => ({
      kind: String(p.kind ?? ''),
      message: String(p.message ?? ''),
      atClick: Number(p.atClick ?? 0),
    })),
  }
}

/** 复现步骤包成一个子图：expectNoErrors 让回放时报错就算没通过，修好以后它就是回归用例 */
export function reproGroup(e: ExploreResult, name: string): GtStep {
  return {
    action: 'group',
    name,
    expectNoErrors: true,
    do: structuredClone(e.repro?.steps ?? []),
  }
}

/**
 * 「存成脚本」：照原脚本（对象、准备、收尾都留着）抄一份，乱点那一步换成复现子图，同一列里它后面的步骤去掉
 * （问题出在乱点里，后面的步骤和复现无关）。找不到那一步（脚本改过、在子脚本里）时只放复现子图，准备和收尾照留
 */
export function reproScript(doc: GtScript | undefined, at: GtPath | undefined, e: ExploreResult, groupName: string) {
  const out = structuredClone((doc ?? { steps: [] }) as Record<string, unknown>)
  delete out.name
  delete out.kind
  delete out.schemaVersion
  const group = reproGroup(e, groupName)
  const here = at && getAt(out, at)
  const place = here && isObj(here) && here.action === 'explore' ? placeOf(out, at) : undefined
  const slot = place ? getAt(out, place.slot) : undefined
  if (place && Array.isArray(slot)) slot.splice(place.index, slot.length - place.index, group)
  else out.steps = [group]
  const tags = Array.isArray(out.tags) ? out.tags.filter((x) => x !== 'selftest') : []
  out.tags = tags.includes('explore-repro') ? tags : [...tags, 'explore-repro']
  return out
}
