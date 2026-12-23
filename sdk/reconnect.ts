import { useEffect, useRef } from 'react'
import type { WebHost } from './web.ts'

/**
 * 推送断过、又连上时补取一次（各插件共用；这个文件是本仓库自己的，不是面板接口的副本）。
 *
 * host.events 的推送只发给连着的页面：断线、面板重启、浏览器让标签页休眠，或者标签页开多了后台那几个
 * 让出连接（面板 web/src/lib/live/page-stream.ts），这段时间推的都收不到，重新连上也不会补发。
 * 所以「打开时取一次、之后只听推送」的地方都要配上补取，不然停在断开前的样子，要手动刷新才变。
 *
 * 用法：组件里 useReconnect(events, 重取)；不在 React 里的（模块级的小仓库）用 onReconnect；
 * 连上还要向服务端登记的用 onConnected，again 为 true 就是断过。补取失败时留着已有的内容，不要清空。
 */
type Events = Pick<WebHost['events'], 'conn' | 'onConnect'>

/** 在这个页面里连上过的推送通道（每个插件一份）：断着的时候才挂上来的组件，靠它认出下一次连上是重连 */
const met = new WeakSet<Events>() // 模块状态：运行时，跟着页面

/**
 * 每次连上回调一次，again 为 true 是断过又连上的。
 * 挂上来的那一次不算：已经连着时 onConnect 会马上回调，页面刚打开时第一次连上也会，这两次组件自己都正在取数据
 */
export function onConnected(events: Events, fn: (conn: string, again: boolean) => void) {
  let again = met.has(events) && !events.conn()
  return events.onConnect((conn) => {
    met.add(events)
    const back = again
    again = true
    fn(conn, back)
  })
}

/** 断过又连上时回调（补取一次）；返回撤掉的函数 */
export const onReconnect = (events: Events, fn: () => void) =>
  onConnected(events, (_, again) => {
    if (again) fn()
  })

/** 组件里用：断过又连上时调最新的 fn，卸载自动撤掉 */
export function useReconnect(events: Events, fn: () => void) {
  const cb = useRef(fn)
  cb.current = fn
  useEffect(() => onReconnect(events, () => cb.current()), [events])
}
