import type { ArrivalWatcher } from '../../../sdk/server.ts'
import { liveCards, rpc, type Card } from '../instances.ts'
import { getProject } from '../registry.ts'
import type { UeProject } from '../types.ts'
import { c, t } from '../util.ts'
import { listen } from './stream.ts'
import { arrivalState, condsOf, type Resolved } from './arrival-state.ts'

/**
 * 到达判断（面板插件接口 22，ADR 0093）：Agent 请用户进到玩法点时写的 until（{by: 'ue', label, map, pie, all: [条件…]}），
 * 用 GameTest 的 gt.watch 登记一条 gt.resolve conds 查询，编辑器只在结果变了时推，这里换算成卡片上的勾交给面板。
 * 不用改 UE 侧：gt.watch（GameTest 1.10）和 conds（统一条件）都是现成的。
 * 「录一段给它」走 gt.record.start（group: true，录成一个步骤段），面板停止时 gt.record.stop，录下的文件交给 Agent
 */

const TTL_MS = 60_000
/** 比 TTL 短：续租晚了编辑器会把登记挤掉 */
const RENEW_MS = 40_000
/** 编辑器没开、登记失败时隔多久再试 */
const RETRY_MS = 10_000

/** 连最新启动的编辑器（游戏在编辑器的 PIE 里跑） */
async function editorCard(p: UeProject): Promise<Card | undefined> {
  const cards = (await liveCards(p.root)).filter((x) => x.kind === 'editor')
  return cards.sort((a, b) => (a.startedAt < b.startedAt ? 1 : -1))[0]
}

export const ueArrival: ArrivalWatcher = {
  by: 'ue',
  async watch(req, emit) {
    const p = await getProject(req.project.id)
    if (!p) throw new Error(t('这个项目还没在 UE 页接入'))
    const u = req.until
    const until = { map: typeof u.map === 'string' ? u.map.trim() : '', pie: u.pie === true }
    const conds = condsOf(u.all)
    const id = `arrival-${req.taskId}`.slice(0, 80)
    const query = { op: 'gt.resolve', args: { conds: conds.map((x, i) => ({ id: `c${i}`, cond: x.cond })) } }
    let stopped = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let card: Card | undefined
    let recording = false
    let saved: string | undefined
    const push = (r: Resolved) => {
      if (!stopped) emit(arrivalState(until, conds, r))
    }
    const fail = (error: string) => {
      if (!stopped) emit({ items: arrivalState(until, conds, { error }).items, arrived: false, error })
    }
    const unlisten = await listen(p, id, (msg) => {
      if (msg.event !== 'gt.watch' || msg.id !== id) return
      const res = (msg.results as Record<string, Resolved> | undefined)?.q
      if (res) push(res)
    })
    // 登记（同一个 id 再登记就是续租）；编辑器没开、GameTest 太旧时报给卡片，过一会儿再试
    const register = async () => {
      if (stopped) return
      try {
        card = await editorCard(p)
        if (!card) {
          fail(t('编辑器没开：开了会自动接着判断，也可以到了手动点「完成了」'))
          timer = setTimeout(() => void register(), RETRY_MS)
          return
        }
        const r = await rpc(card, 'gt.watch', { id, items: { q: query }, intervalMs: 300, ttlMs: TTL_MS })
        const res = (r.results as Record<string, Resolved> | undefined)?.q
        if (res) push(res)
        timer = setTimeout(() => void register(), RENEW_MS)
      } catch (e) {
        fail(t('判断不了：{error}（GameTest 要 1.10 以上）', { error: (e as Error).message }))
        timer = setTimeout(() => void register(), RETRY_MS)
      }
    }
    await register()
    return {
      async stop() {
        stopped = true
        clearTimeout(timer)
        unlisten()
        if (card) await rpc(card, 'gt.watch', { id, stop: true }, 5000).catch(() => undefined)
        if (recording && card) {
          recording = false
          const r = await rpc(card, 'gt.record.stop', {}, 30000).catch((e: Error) => {
            c().log.warn('UE：停止「到玩法点」的录制失败', { error: e.message })
            return undefined
          })
          if (typeof r?.path === 'string') saved = r.path
        }
      },
      async record() {
        if (!card) throw new Error(t('编辑器没开，没法录'))
        const name = `${t('到玩法点')} ${typeof u.label === 'string' ? u.label : ''}`.trim().slice(0, 60)
        await rpc(card, 'gt.record.start', { name, group: true })
        recording = true
        return t('正在录你的操作（GameTest 录制「{name}」），点完成或条件成立时停下交给它', { name })
      },
      recorded: async () => saved,
    }
  },
}
