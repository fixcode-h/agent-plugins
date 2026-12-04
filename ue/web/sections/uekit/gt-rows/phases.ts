/**
 * 脚本的三段（预备 setup / 开始 steps / 结束 teardown，GameTest 2.8.0）和运行记录的分级：
 * 对话卡片、报告、运行记录共用这一份，不依赖 React，单测直接跑（phases.test.ts）。
 *
 * 用户 2026-11-27 定：三段在每个脚本里都在（空的运行时跳过）；预备没通过算「前置不满足」不算失败；
 * call 进去的子脚本步骤缩进挂在调用那一步下面，不和主脚本的步骤排在同一级。
 * 用户 2026-11-30：段名改成「预备 / 开始 / 结束」（原来的执行前 / 执行 / 执行后看不出是串起来跑的）；
 * group、循环这类块里的步骤也缩进挂在块下面，段的「第 n/m 步」只数顶层，列出来的行和步数对得上。
 */

import { t } from '../../../host.ts'

export type PhaseKey = 'setup' | 'steps' | 'teardown'
export const PHASE_ORDER: readonly PhaseKey[] = ['setup', 'steps', 'teardown']

/** 段名（界面上的叫法；脚本字段名 setup / steps / teardown 不变） */
export const PHASE_TITLE: Record<PhaseKey, () => string> = {
  setup: () => t('预备'),
  steps: () => t('开始'),
  teardown: () => t('结束'),
}

/** 运行记录里分段、分级用到的字段 */
export interface PhaseRecord {
  index?: number
  action?: string
  status: string
  path?: string
  id?: string
  setup?: boolean
  teardown?: boolean
  block?: boolean
  warn?: boolean
  /** 被现场重试取代的失败（GameTest 2.13.0）：不算失败 */
  superseded?: boolean
  /** 在哪个 call 里跑的：外层到内层每个 call 步骤的 id（GameTest 2.8.0） */
  calls?: string[]
}

/**
 * 记录属于哪段。GameTest 2.9.5 起段里所有记录（块里的、子脚本里的）都带 setup / teardown；
 * 更早的只给段的直接子步骤标，块里的按路径前缀认，子脚本里的按最外层调用那一步的路径认（调用写了 id 时认不出，算开始段）
 */
export function phaseOf(r: Pick<PhaseRecord, 'setup' | 'teardown' | 'path' | 'calls'>): PhaseKey {
  if (r.setup) return 'setup'
  if (r.teardown) return 'teardown'
  const at = r.calls?.length ? r.calls[0] : (r.path ?? '')
  return at.startsWith('setup.') ? 'setup' : at.startsWith('teardown') ? 'teardown' : 'steps'
}

/** 一条记录的唯一键：不同段、不同子脚本里的 index / path 会重，合起来才不撞 */
export const recordKey = (r: PhaseRecord) =>
  [phaseOf(r), ...(r.calls ?? []), r.path ?? `#${r.index}`, r.block ? 'block' : ''].join('|')

/** 分级后的一行：step 为空是还没收到记录的调用或块（子脚本、块正在跑，它自己的记录要等跑完才有） */
export interface TreeRow<S> {
  step?: S
  /** 还没跑到的顶层步骤（脚本里的定义，pendingRows 补的）：列出来但不打勾 */
  pending?: Record<string, unknown>
  /** 下一个要跑的（正在跑的段里第一个没跑到的） */
  next?: boolean
  /** 占位行是什么：call = 调用（key 是调用那一步的 id 或路径），block = group、循环这类块（key 是块的路径） */
  kind?: 'call' | 'block'
  /** 在一个已经跑完（没失败）的块里：跑着的卡片收起这些行，只留块那一行 */
  inDone?: boolean
  /** 调用 / 块占位行显示的名字（call 步骤的 id、块的路径） */
  key: string
  depth: number
  /** 循环、整块重做里同一步跑了几次（大于 1 才有）：只列一行，step 是最后一次的记录 */
  times?: number
  /**
   * 所在的块还开着、已经进了下一轮，这一行这一轮还没跑到：step 是上一轮留下的记录。
   * 跑着的卡片按「等待」画（用户 2026-12-04：上面那步在转圈、下面却打着勾，看着像跑反了）
   */
  stale?: boolean
  /** 还开着的块现在跑到第几轮（大于 1 才有，循环、整块重做） */
  round?: number
}

interface Node<S> {
  step?: S
  key: string
  kind?: 'call' | 'block'
  times?: number
  children: Node<S>[]
  /** 最后一次走到这个节点的先后序号（下面 touch 记的） */
  at?: number
  /** 子节点里上一次走到的是第几个：又从前面的走起就是进了下一轮 */
  last?: number
  /** 这一轮从哪个序号起：子节点的 at 比它小就是上一轮留下的 */
  roundAt?: number
  round?: number
}

const isCall = (r: PhaseRecord) => r.block === true && r.action === 'call'
const keyOf = (r: PhaseRecord) => r.id || r.path || `#${r.index}`

/**
 * 块里步骤的上级块路径，由外到内：`setup.0.do.1.then.0` → [`setup.0`, `setup.0.do.1`]。
 * 附带 GM（`<路径>.hooks.<组>.<序号>`）和附带 GM 外面那层（`<路径>#hooks`）跟主步骤排在同一级：按主步骤的路径算
 */
export function blockParents(path: string | undefined): string[] {
  const main = path?.split('#')[0].split('.hooks.')[0]
  if (!main) return []
  const seg = main.split('.')
  const out: string[] = []
  for (let i = 1; i < seg.length - 1; i++) if (/^\d+$/.test(seg[i])) out.push(seg.slice(0, i + 1).join('.'))
  return out
}

/**
 * 按层级排：调用 / 块那一步在前，子脚本和块里的步骤缩进跟在下面（记录里调用、块那一步是里面跑完才记的，排在子步骤后面，这里挪到前面）。
 * 同一个调用跑了几次（循环里）各自成组：调用记录到了就把这一组收口，下一次的子步骤另起一个占位。
 * 循环（loop until 轮询）、整块重做里的步骤每轮都有一条记录（用户 2026-11-30：「等交互物创建」下面列了 8 条「查交互物实例 ID」），
 * 同一层里路径相同的步骤、块合成一行，记最后一次的结果和跑了几次
 */
export function callTree<S extends PhaseRecord>(records: S[]): TreeRow<S>[] {
  const root: Node<S> = { key: '', children: [] }
  // 还开着（自己的记录没到）的调用和块：链路 → 节点
  const open = new Map<string, Node<S>>()
  const SEP = '\u0001'
  let tick = 0
  /**
   * 走到 parent 下的子节点 n：子节点又从前面的（或同一个又记了一轮）走起，就是 parent 进了下一轮。
   * again：n 是上一轮已经跑完、这次重新走进来的（叶子又来一条记录、跑完的块又打开）
   */
  const touch = (parent: Node<S>, n: Node<S>, again: boolean) => {
    const idx = parent.children.indexOf(n)
    if (parent.last !== undefined && (idx < parent.last || (idx === parent.last && again))) {
      parent.round = (parent.round ?? 1) + 1
      parent.roundAt = tick + 1
    }
    parent.last = idx
    n.at = ++tick
  }
  /** 跑完的块又打开（外层循环的下一轮）：它自己的轮次从头数 */
  const reopen = (n: Node<S>) => {
    n.round = undefined
    n.last = undefined
    n.roundAt = tick + 1
  }
  /**
   * 同一层里已经跑完一轮的块：循环下一轮接着往它里面合（调用不合，各自一组）。
   * 按记录的路径认，不只按 key：块写了 id 又没走分支（「条件都不成立，没有 else」，里面没有子步骤）时，
   * 它是直接按 id 当 key 记下的，只比 key 会和下一轮按路径开的占位对不上，每轮各列一行（用户 2026-12-03）
   */
  const sameBlock = (parent: Node<S>, path: string) =>
    parent.children.find((c) => c.kind === 'block' && !!c.step && (c.key === path || c.step.path === path))
  const child = (parent: Node<S>, id: string, key: string, kind: 'call' | 'block') => {
    let n = open.get(id)
    let again = false
    if (!n) {
      n = (kind === 'block' && sameBlock(parent, key)) || undefined
      if (n) {
        again = true
        reopen(n)
      } else {
        n = { key, kind, children: [] }
        parent.children.push(n)
      }
      open.set(id, n)
    }
    touch(parent, n, again)
    return n
  }
  /** 记下块 / 步骤这一轮的记录：已经有上一轮的就数一次 */
  const record = (n: Node<S>, r: S) => {
    if (n.step) n.times = (n.times ?? 1) + 1
    n.step = r
  }
  /** 按调用链走到这一层（调用那一步自己在块里、写的是路径时先进块） */
  const chainOf = (r: PhaseRecord) => {
    let parent = root
    let id = ''
    for (const c of r.calls ?? []) {
      for (const b of blockParents(c)) parent = child(parent, (id += SEP + 'b:' + b), b, 'block')
      parent = child(parent, (id += SEP + 'c:' + c), c, 'call')
    }
    return { parent, id }
  }
  /** 再按路径走进块 */
  const intoBlocks = (at: { parent: Node<S>; id: string }, path?: string) => {
    let { parent, id } = at
    for (const b of blockParents(path)) parent = child(parent, (id += SEP + 'b:' + b), b, 'block')
    return { parent, id }
  }
  const close = (id: string) => {
    open.delete(id)
    // 收口：它下面还开着的（理论上没有）一起关掉
    for (const k of [...open.keys()]) if (k.startsWith(id + SEP)) open.delete(k)
  }
  for (const r of records) {
    const chain = chainOf(r)
    if (r.block === true) {
      // 调用写了 id 时子步骤的占位在调用链这一层（认不出它在哪个块里），先在这一层找；再按路径进块找
      const at = isCall(r) && r.id && open.has(chain.id + SEP + 'c:' + r.id) ? chain : intoBlocks(chain, r.path)
      const ids = isCall(r) ? [at.id + SEP + 'c:' + keyOf(r), at.id + SEP + 'c:' + (r.path ?? '')] : []
      ids.push(at.id + SEP + 'b:' + (r.path ?? ''))
      const hit = ids.find((k) => open.has(k))
      if (hit) {
        record(open.get(hit)!, r)
        close(hit)
        continue
      }
      const again = !isCall(r) && r.path ? sameBlock(at.parent, r.path) : undefined
      if (again) record(again, r)
      else at.parent.children.push({ step: r, key: keyOf(r), kind: isCall(r) ? 'call' : 'block', children: [] })
      touch(at.parent, again ?? at.parent.children.at(-1)!, !!again)
      continue
    }
    const parent = intoBlocks(chain, r.path).parent
    const again = r.path ? parent.children.find((c) => !c.kind && c.step?.path === r.path) : undefined
    if (again) record(again, r)
    else parent.children.push({ step: r, key: keyOf(r), children: [] })
    touch(parent, again ?? parent.children.at(-1)!, !!again)
  }
  // 记录走完还开着的块：只有它们的子节点会是「这一轮还没跑到」
  const running = new Set(open.values())
  const out: TreeRow<S>[] = []
  const walk = (n: Node<S>, depth: number, inDone: boolean, staleUp: boolean) => {
    for (const c of n.children) {
      // 上一轮留下的：外层已经是上一轮的，或者所在的块还开着、这一轮还没走到它
      const stale = staleUp || (running.has(n) && (c.at ?? 0) < (n.roundAt ?? 0))
      out.push({
        step: c.step,
        key: c.key,
        depth,
        ...(!c.step && c.kind && { kind: c.kind }),
        ...(inDone && { inDone }),
        ...(c.times && c.times > 1 && { times: c.times }),
        ...(stale && { stale }),
        ...(running.has(c) && !stale && c.round && c.round > 1 && { round: c.round }),
      })
      // 跑完没失败的块（调用不算：子脚本的步骤照旧挂着看）里的行，跑着的卡片可以收起
      const done = inDone || (c.kind === 'block' && !!c.step && c.step.status !== 'failed')
      walk(c, depth + 1, done, stale)
    }
  }
  walk(root, 0, false, false)
  return out
}

/**
 * 列出来的步骤（和报告、卡片上的行一一对应）：去掉附带 GM 外面那层、块和调用那一步自己，循环里同一步跑几轮只算一次。
 * 卡片头上的「N 步」、报告的「共 N 步」都按它数，不按记录条数（循环轮询会让记录数翻好几倍）
 */
export function listedSteps<S extends PhaseRecord>(records: S[]): S[] {
  const mine = records.filter((r) => !String(r.path ?? '').endsWith('#hooks'))
  return PHASE_ORDER.flatMap((p) => callTree(mine.filter((r) => phaseOf(r) === p)))
    .map((x) => x.step)
    .filter((s): s is S => !!s && !s.block)
}

export type PhaseState =
  'pending' | 'running' | 'paused' | 'passed' | 'failed' | 'blocked' | 'warned' | 'empty' | 'skipped'

export interface PhaseGroup<S> {
  phase: PhaseKey
  rows: TreeRow<S>[]
  /** 这段顶层做了几步 / 共几步（gt.job 的 phases；旧 GameTest 没有时按记录数） */
  done: number
  total?: number
  state: PhaseState
  /** 这段失败了几步（不算警告、被现场重试取代的） */
  failed: number
}

export interface PhaseCounts {
  phase?: string
  phases?: Partial<Record<PhaseKey, { done: number; total: number }>>
  /** 没有 phases 时（看报告）每段共几步：按脚本各段的步数，没跑的段也能写出几步没跑 */
  totals?: Partial<Record<PhaseKey, number>>
  /** 整次运行停住了（断点、to / through、失败后现场停住）：正在跑的那段是 paused，不再转圈 */
  paused?: boolean
}

const bad = (r: PhaseRecord) => r.status === 'failed' && !r.warn && !r.superseded

/** 这次运行的结论：预备段有失败就是前置不满足（GameTest 2.8.0 报告的 outcome；旧版按记录推） */
export function outcomeOf(records: PhaseRecord[]): 'passed' | 'failed' | 'blocked' {
  const first = records.find(bad)
  if (first) return phaseOf(first) === 'setup' ? 'blocked' : 'failed'
  return records.some((r) => r.status === 'skipped' && phaseOf(r) !== 'teardown') ? 'failed' : 'passed'
}

/**
 * 三段各一组（空的段也给，界面显示「没有步骤，跳过」）。live：还在跑；job 给了 phase / phases 时按它定进度和当前段
 */
export function groupPhases<S extends PhaseRecord>(records: S[], o: PhaseCounts & { live: boolean }): PhaseGroup<S>[] {
  const outcome = outcomeOf(records)
  const current = o.live ? currentPhase(records, o) : undefined
  return PHASE_ORDER.map((phase, i) => {
    const mine = records.filter((r) => phaseOf(r) === phase)
    const count = o.phases?.[phase]
    const rows = callTree(mine)
    // 顶层跑完了几步：按记录自己数（第 0 层、有记录的；附带 GM 外面那层 <路径>#hooks 和主步骤算一步）。
    // GameTest 2.9.5 前 gt.job 的 phases 不数 group 这类块，取两者大的；报告只回最后几步时它的更准
    // 卡片补的「正在跑」那一条（status running，GameTest 2.16.0 的 current）还没做完，不算
    const top = new Set(
      rows
        .filter((x) => x.depth === 0 && x.step && x.step.status !== 'running')
        .map((x) => (x.step?.path ?? x.key).split('#')[0]),
    )
    const total = count?.total ?? o.totals?.[phase]
    const done = Math.min(Math.max(count?.done ?? 0, top.size), total ?? Infinity)
    let state: PhaseState
    if (total === 0) state = 'empty'
    else if (current === phase) state = o.paused ? 'paused' : 'running'
    else if (current && PHASE_ORDER.indexOf(current) < i) state = 'pending'
    else if (mine.some(bad)) state = phase === 'setup' ? 'blocked' : 'failed'
    else if (!mine.length)
      state = !o.live && outcome === 'blocked' && phase === 'steps' ? 'skipped' : o.live ? 'pending' : 'empty'
    else if (mine.every((r) => r.status === 'skipped')) state = 'skipped'
    else if (mine.some((r) => r.warn)) state = 'warned'
    else state = 'passed'
    return { phase, rows, done, total, state, failed: mine.filter(bad).length }
  })
}

export const isPhaseKey = (p: unknown): p is PhaseKey => (PHASE_ORDER as readonly unknown[]).includes(p)

/** 正在跑哪段：job 给了就用；否则按最后一条记录，一条都没有时是第一个有步骤的段 */
function currentPhase(records: PhaseRecord[], o: PhaseCounts): PhaseKey {
  if (isPhaseKey(o.phase)) return o.phase
  const last = records[records.length - 1]
  if (last) return phaseOf(last)
  return PHASE_ORDER.find((p) => (o.phases?.[p]?.total ?? 1) > 0) ?? 'steps'
}

/** 顶层这一步在本段的下标：`steps.3`、`setup.0.do.1` → 3、0；子脚本里的记录（带 calls）不算 */
function topIndex(r: PhaseRecord, phase: PhaseKey) {
  if (r.calls?.length) return undefined
  const m = new RegExp(`^${phase}\\.(\\d+)`).exec(r.path ?? '')
  return m ? Number(m[1]) : undefined
}

/**
 * 跑着时把这段还没跑到的顶层步骤补在已跑的后面（用户 2026-11-27：下一步要执行的也显示，跑完才打勾）。
 * outline 是脚本里这段的顶层步骤；已经有记录的（块跑了一半时子步骤有记录）和正在跑的调用（占位行）都算跑到了。
 * next：这段正在跑，第一个没跑到的就是下一步
 */
export function pendingRows<S extends PhaseRecord>(
  phase: PhaseKey,
  records: S[],
  rows: TreeRow<S>[],
  outline: Record<string, unknown>[] | undefined,
  next: boolean,
): TreeRow<S>[] {
  if (!outline?.length) return []
  const seen = new Set<number>()
  for (const r of records) {
    const i = phaseOf(r) === phase ? topIndex(r, phase) : undefined
    if (i !== undefined) seen.add(i)
  }
  // 子脚本还在跑的调用：占位行的 key 是调用那一步的 id（或路径）
  const calling = new Set(rows.filter((r) => !r.step && r.depth === 0).map((r) => r.key))
  // 正在跑的是调用或块（最后一条是子步骤、块自己的记录还没到）时，下一步还没开始
  const last = records.filter((r) => phaseOf(r) === phase).at(-1)
  const busy =
    calling.size > 0 || (!!last && (!!last.calls?.length || new RegExp(`^${phase}\\.\\d+\\.`).test(last.path ?? '')))
  next = next && !busy
  const out: TreeRow<S>[] = []
  outline.forEach((def, i) => {
    const id = typeof def.id === 'string' ? def.id : ''
    if (seen.has(i) || calling.has(`${phase}.${i}`) || (id && calling.has(id))) return
    out.push({ pending: def, key: id || `${phase}.${i}`, depth: 0, next: next && !out.length })
  })
  return out
}
