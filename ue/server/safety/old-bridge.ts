import { olderVersion, rpc, type Card } from '../instances.ts'

/**
 * UELink 2.29.0 之前的编辑器（用户要自己重新编译才会升上来，两边会同时存在很久）缺的几样保护，在面板这边补：
 * 连带弄脏了哪些包它报不全，改蓝图时断掉的连线、还有没有人在用它不说。
 */
export const SAFE_BRIDGE = '2.29.0'
export const isOldBridge = (card: Pick<Card, 'bridge'>) => olderVersion(card.bridge || '0.0.0', SAFE_BRIDGE)

/** 执行后比执行前多出来的没保存的包 */
export function newlyDirty(before: string[], after: string[]) {
  const had = new Set(before)
  return after.filter((p) => !had.has(p))
}

/** 问不到时回 undefined：当成一个都没有的话，后面查到的全会算成这一步改的，把别人改的也记到自己名下 */
async function dirtyNow(card: Card): Promise<string[] | undefined> {
  const r = await rpc(card, 'asset.dirty', {}, 15000).catch(() => undefined)
  return r && ((r.items as { package: string }[] | undefined) ?? []).map((i) => i.package)
}

/**
 * 前后各问一次没保存的包，多出来的算这一步弄脏的。旧 UELink 的 Python（什么都不报）和放 Actor 用：
 * 后者报的里面没有关卡，世界分区里是 Actor 自己的包，之后不写 packages 的保存会说「不是这个对话改的」。
 * 删 Actor 不能用：旧版删完会把用户手动改过的别的关卡也列出来，多出来的不一定是这一步改的
 */
export async function withDirtyDiff<T>(card: Card, run: () => Promise<T>): Promise<{ res: T; dirtied: string[] }> {
  const before = await dirtyNow(card)
  const res = await run()
  const after = before && (await dirtyNow(card))
  return { res, dirtied: before && after ? newlyDirty(before, after) : [] }
}

/** 会断线、删东西、换根的蓝图操作：2.29 起默认拦下或报出来，以前直接做、什么都不说 */
const UNCHECKED = [
  'connect',
  'remove_variable',
  'remove_component',
  'remove_function',
  'remove_node',
  'reparent',
  'add_component',
]

/**
 * 旧 UELink 上改蓝图的提醒：工具说明写的是「会顶掉执行线就失败」，在旧版上没报错不等于没断。
 * 不拦：拦了旧版就没法改蓝图了
 */
export function oldEditNote(card: Pick<Card, 'bridge'>, op: string, args: Record<string, unknown>): string | undefined {
  if (op !== 'bp.edit' || !isOldBridge(card)) return undefined
  const items = Array.isArray(args.items) ? (args.items as Record<string, unknown>[]) : []
  const ops = [args.ops, ...items.map((i) => i.ops)].flatMap((x) =>
    Array.isArray(x) ? (x as Record<string, unknown>[]) : [],
  )
  const risky = [
    ...new Set(
      ops
        .filter((o) => UNCHECKED.includes(String(o?.op)) || (o?.op === 'set_variable' && o.type !== undefined))
        .map((o) => String(o.op)),
    ),
  ]
  if (!risky.length) return undefined
  return `这个编辑器里的 UELink 是 ${card.bridge || '很旧的版本'}，${risky.join('、')} 会不会顶掉原来的执行线、还有没有节点在用、要不要换场景根，它都不检查也不报（replace / force / asRoot 也不认）。没报错不等于没断：保存前用 ue_blueprint action=graph 和 outline 核对原来的逻辑还接着。升级到 ${SAFE_BRIDGE} 才会自动拦`
}
