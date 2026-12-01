import type { GmObject } from '../../../../shared/gm/schema.ts'
import { op } from '../../../api.ts'
import { t } from '../../../host.ts'
import { directRefSupported } from '../../uekit/gt-ref/gate.tsx'

/**
 * 对象库存 Lua 对象时当场核对一次（GameTest 提前监听事件计划 O7）：Lua 类（`lua:模块`）、Lua 模块来源（`@luaMod.X`）
 * 写错一个字、模块还没加载时，以前要等到调用才报「找不到」。保存时问一次 gt.resolve，找不到就把原因存进对象的 warn，
 * 左栏标黄。只在游戏开着时核对：Lua 实例只在游戏里有，游戏没开时核对只会得到「没有游戏世界」
 */
export const isLuaObj = (o: Pick<GmObject, 'ref' | 'src'>) =>
  !!(o.ref?.class.startsWith('lua:') || o.src?.startsWith('@luaMod.') || o.src?.startsWith('@luaG.'))

type Hit = { count?: number; error?: string }

/** 核对时的环境：游戏开着没有、GameTest 版本（来源字符串要 2.15.0 的 gt.resolve 才数得了） */
export interface PrecheckEnv {
  game: boolean
  gameTest?: string
}

/** 核对结果：找不到的原因；找到了、不是 Lua 对象、游戏没开、GameTest 太旧问不了都返回 undefined（不标黄） */
export async function luaWarn(project: string, o: Pick<GmObject, 'ref' | 'src'>, env: PrecheckEnv) {
  if (!env.game || !isLuaObj(o)) return undefined
  if (o.src && !directRefSupported(env.gameTest)) return undefined
  try {
    // 来源字符串按场景 objects 的写法给（名字 → 来源），GameTest 2.15.0 起按直接给的对象数命中
    const args = o.src ? { refs: [{ id: 'o', ref: 'o' }], objects: { o: o.src } } : { refs: [{ id: 'o', ref: o.ref }] }
    const r = await op<{ refs?: Hit[] }>(project, 'gt.resolve', args)
    const it = r.refs?.[0]
    if (it?.error) return it.error
    if (!it?.count) return t('保存时游戏里一个都没找到：模块还没加载、类名写错，或者这时候还没有实例')
    return undefined
  } catch {
    return undefined
  }
}

/** 带上核对结果的对象：找到了就去掉旧的 warn */
export async function withLuaWarn<T extends GmObject>(project: string, o: T, env: PrecheckEnv): Promise<T> {
  const { warn: _old, ...rest } = o
  if (!env.game) return o
  const warn = await luaWarn(project, o, env)
  return (warn ? { ...rest, warn } : rest) as T
}
