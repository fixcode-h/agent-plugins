/**
 * 测试覆盖地图（GameTest 全面审视 T2）的纯计算：只算「碰过」，不做代码行覆盖。
 * 碰过 = 跑过（history 里有记录）的脚本里引用过：对象引用里的 WBP 类（`class`）、`gm.run` 调的 GM。
 * 用脚本内容而不是逐次运行报告：报告不记「用了哪个类」，而脚本跑过就说明里面的引用都被走过或至少尝试过；
 * 被 skipIf 跳过、if 没进的分支也算碰过，这是有意的宽口径，界面上写明「只算碰过」
 */

export interface GtCoverageGroup {
  /** 全部（项目里的 WBP / GM 列表） */
  total: number
  touched: number
  /** 没被任何跑过的脚本碰过的，按名字排，最多 UNTOUCHED_MAX 个 */
  untouched: string[]
  /** 没碰过的总数（untouched 截断后看这个） */
  untouchedCount: number
}

export interface GtCoverage {
  wbp: GtCoverageGroup
  gm: GtCoverageGroup
  /** 统计了几份跑过的脚本 */
  scripts: number
}

export const UNTOUCHED_MAX = 300

/** WBP 类名对得上就行：去掉生成类的 _C 后缀，大小写不敏感 */
export const wbpKey = (name: string) => name.replace(/_C$/i, '').toLowerCase()

/** 一份脚本里引用的 WBP 类和 GM 名（整份 JSON 走一遍：步骤、块、objects、守护里都可能有） */
export function refsOf(doc: unknown): { wbp: Set<string>; gm: Set<string> } {
  const wbp = new Set<string>()
  const gm = new Set<string>()
  const walk = (v: unknown, depth: number) => {
    if (depth > 40 || v === null || typeof v !== 'object') return
    if (Array.isArray(v)) {
      for (const x of v) walk(x, depth + 1)
      return
    }
    const o = v as Record<string, unknown>
    if (typeof o.class === 'string' && /^WBP_/i.test(o.class)) wbp.add(wbpKey(o.class))
    if (o.action === 'gm.run' && o.gm && typeof o.gm === 'object') {
      const name = (o.gm as { name?: unknown }).name
      if (typeof name === 'string' && name) gm.add(name.toLowerCase())
    }
    for (const x of Object.values(o)) walk(x, depth + 1)
  }
  walk(doc, 0)
  return { wbp, gm }
}

function group(all: string[], touched: Set<string>, key: (s: string) => string): GtCoverageGroup {
  const names = [...new Set(all)]
  const untouched = names.filter((n) => !touched.has(key(n))).sort((a, b) => a.localeCompare(b))
  return {
    total: names.length,
    touched: names.length - untouched.length,
    untouched: untouched.slice(0, UNTOUCHED_MAX),
    untouchedCount: untouched.length,
  }
}

/** docs：跑过的脚本内容；wbps：项目里全部 WBP 类名；gms：全部 GM 名 */
export function coverageOf(docs: unknown[], wbps: string[], gms: string[]): GtCoverage {
  const wbp = new Set<string>()
  const gm = new Set<string>()
  for (const d of docs) {
    const r = refsOf(d)
    r.wbp.forEach((x) => wbp.add(x))
    r.gm.forEach((x) => gm.add(x))
  }
  return {
    wbp: group(
      wbps.map((n) => n.replace(/_C$/i, '')),
      wbp,
      wbpKey,
    ),
    gm: group(gms, gm, (s) => s.toLowerCase()),
    scripts: docs.length,
  }
}
