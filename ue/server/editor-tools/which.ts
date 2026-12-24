import { liveCards, pickOne, pidOf, type Card } from '../instances.ts'
import type { OpCtx } from '../ops.ts'

/**
 * 只有编辑器做得了的动作（换地图、开关 PIE、Live Coding、放 Actor……）发给哪个编辑器：目标写的是某个编辑器的 PID 就用它，
 * 写的是游戏进程、或没写时用开着的那个编辑器。开着两个又没写 PID：Agent 调的列出来让它选（pickCard 的 strict），
 * 以前悄悄取进程号小的那个。一个都没开回 undefined
 */
export async function editorOf(ctx: OpCtx): Promise<Card | undefined> {
  const cards = (await liveCards(ctx.project.root)).filter((x) => x.kind === 'editor')
  if (!cards.length) return undefined
  const pid = pidOf(ctx.target?.instance)
  return pickOne(
    cards,
    { instance: cards.some((x) => x.pid === pid) ? pid : 'editor' },
    { strict: ctx.actor.kind === 'agent' },
  )
}

/** 把目标钉在这个编辑器上：一个动作要发好几次请求，中途不能换一个 */
export const atCard = (ctx: OpCtx, card: Card): OpCtx => ({ ...ctx, target: { instance: card.pid } })

/** 没开编辑器时目标仍写「编辑器」：由选进程那一步报「没有找到目标实例」 */
export async function atEditor(ctx: OpCtx): Promise<OpCtx> {
  const card = await editorOf(ctx)
  return card ? atCard(ctx, card) : { ...ctx, target: { instance: 'editor' } }
}
