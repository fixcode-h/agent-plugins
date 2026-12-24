import { useMemo, useState } from 'react'
import { op, pget, ppost, useAction } from '../api.ts'
import { useUe } from '../ctx.tsx'
import { h, t } from '../host.ts'
import { writeCall, type InheritedComp } from './inherited.ts'
import { isNumberType } from './model.ts'
import type { DetailsApi, Node } from './rows.tsx'

/** 这次在网页上改过的值（对象路径 | 属性路径 → 原值），换分区、换对象再回来也保留，行尾给重置箭头 */
const changed = new Map<string, unknown>()

/** 网页上填的文字换成交给桥接的值：布尔、数字按类型转，像 JSON 的按 JSON，其余原样交给桥接按 UE 文本格式（ImportText）写 */
export function toValue(n: Node, raw: string): unknown {
  if (n.type === 'bool' || typeof n.value === 'boolean') return raw === 'true'
  if ((isNumberType(n.type ?? '') || typeof n.value === 'number') && raw.trim() !== '' && !isNaN(Number(raw)))
    return Number(raw)
  if (/^[[{]/.test(raw.trim())) {
    try {
      return JSON.parse(raw)
    } catch {
      // 不是 JSON 就按 UE 的文本格式交给桥接
    }
  }
  return raw
}

/** 改值的回包里网页用得上的（set 在顶层，bp.edit 在 results[0]） */
interface Written {
  prev?: unknown
  replicated?: boolean
  client?: boolean
  unchanged?: boolean
  notPropagated?: string[]
}

/**
 * 一个对象的细节面板动作：改值（记原值好重置）、数组加删、固定到监视、展开时取完整值。
 * Actor 的「变换」三行改的是根组件，用同一套，只是 objPath 不一样
 */
export function useDetailsApi(
  objPath: string,
  {
    q,
    reload,
    onReplicatedClient,
    onLeftBehind,
    inherited,
    openRef,
    viewOnly,
  }: {
    q: string
    reload: () => void
    onReplicatedClient?: (prop: string) => void
    /** 每次改完都叫一次：自己单独改过、所以没跟着变的子蓝图和实例（没有就是空的） */
    onLeftBehind?: (prop: string, paths: string[]) => void
    inherited?: InheritedComp
    openRef: DetailsApi['openRef']
    viewOnly?: boolean
  },
): DetailsApi {
  const { project, target } = useUe()
  const { toast } = h()
  const { busy, run } = useAction()
  const [version, setVersion] = useState(0)
  // 继承来的组件第一次改完 path 会换：按蓝图和组件名记，换了之后重置箭头还在
  const id = inherited ? `${inherited.bp}#${inherited.name}` : objPath
  // 还没有自己的一份：改动走 bp.edit（inherited.ts 的 writeCall）
  const viaBp = inherited && !inherited.own ? inherited : undefined
  const write = async (prop: string, args: Record<string, unknown>): Promise<Written> => {
    const c = writeCall(objPath, inherited, prop, args)
    const res = await op<Written & { results?: Written[] }>(project.id, c.op, c.args, target, c.timeout)
    const r = res.results?.[0] ?? res
    onLeftBehind?.(prop, r.notPropagated ?? [])
    return r
  }
  const after = async () => {
    setVersion((v) => v + 1)
    // path 换了属性跟着重取，这里不拿旧的 path 再读一遍：读回来的是父蓝图的旧值，会闪一下
    if (viaBp) await viaBp.reread()
    else reload()
  }
  return useMemo<DetailsApi>(
    () => ({
      q,
      busy,
      version,
      changed: (p) => changed.get(`${id}|${p}`),
      isChanged: (p) => changed.has(`${id}|${p}`),
      noArray: viaBp && t('先改一个值，当前蓝图有了自己的一份之后才能加删元素'),
      setValue: (n, raw) =>
        void run(n.path, async () => {
          if (n.readOnly) return
          const r = await write(n.path, { value: toValue(n, raw) })
          const k = `${id}|${n.path}`
          // bp.edit 的原值太长时只给摘要，拿它重置会写坏：不给箭头
          const cut = (r.prev as { _truncated?: boolean } | null | undefined)?._truncated
          if (!changed.has(k) && !r.unchanged && !cut) changed.set(k, r.prev)
          if (r.replicated && r.client) onReplicatedClient?.(n.path)
          await after()
        }),
      reset: (n) =>
        void run(n.path, async () => {
          const k = `${id}|${n.path}`
          if (!changed.has(k)) return
          await write(n.path, { value: changed.get(k) })
          changed.delete(k)
          await after()
        }),
      // 数组按钮不记原值：整体写回会丢掉实例化子对象，要撤回用操作记录或「放弃改动」
      arrayOp: (prop, action, index) =>
        void run(`${prop}#array`, async () => {
          // set_component 只能整个写值：没有自己的一份之前按钮是灰的，这里再拦一道
          if (viaBp) return
          await write(prop, { array: action, ...(index !== undefined ? { index } : {}) })
          await after()
        }),
      pin: viewOnly
        ? undefined
        : (prop) =>
            void run('pin', async () => {
              const local = await pget<{ watch: { path: string; prop: string }[] }>(project.id, 'local')
              if (local.watch.some((w) => w.path === objPath && w.prop === prop))
                return toast.success(t('已经在监视里了'))
              await ppost(project.id, 'local', { watch: [...local.watch, { path: objPath, prop }] })
              toast.success(t('已固定到监视：{p}', { p: prop }))
            }),
      openRef,
      loadFull: async (p) =>
        (await op<{ value: unknown }>(project.id, 'get', { path: objPath, prop: p }, target)).value,
    }),
    // run、toast 每次渲染都是新的引用，按会变的值重建就够
    // oxlint-disable-next-line react-hooks/exhaustive-deps
    [objPath, id, viaBp?.name, q, busy, version, project.id, target.instance, target.world, viewOnly],
  )
}
