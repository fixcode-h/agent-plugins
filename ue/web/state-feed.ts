import { useEffect } from 'react'
import { pget, ppost, useLoad } from './api.ts'
import { h } from './host.ts'
import type { ProjectState } from '../server/types.ts'

/**
 * 项目概况（实例、桥接、扩展、启动进度……）：服务端推送（server/state-feed/feed.ts），页面不再各自定时取。
 * 进页面先取一份；登记后服务端变了就推 ue-state；断线重连后重新登记（旧连接的登记服务端已经清掉）。
 * 页面切到后台（换标签页、最小化）就取消登记，服务端不再为它每 3 秒查一遍进程；回到前台重新登记，服务端马上算一份推过来。
 * 返回和 useLoad 一样的形状（data / error / reload），UE 页、资源查看页、对话侧栏照旧用
 */

/** 同一个页面里几处一起看同一个项目（UE 页 + 对话侧栏）：只登记一次，最后一个走了才取消 */
const watching = new Map<string, { n: number; stop: () => void }>() // 模块状态：运行时，跟着页面

/**
 * 登记和取消一条发完再发下一条：切走马上切回时两条一起在路上，「取消」后到的话会把刚登记的页面摘掉，之后就收不到推送了
 */
let sending: Promise<unknown> = Promise.resolve()
const send = (projectId: string, conn: string, on: boolean) => {
  sending = sending.then(() => ppost(projectId, 'state/watch', { conn, on }).catch(() => undefined))
}

function watch(projectId: string) {
  const { events } = h()
  // 已经连着时马上回调一次，之后每次重连再回调
  const offConn = events.onConnect((conn) => {
    if (!document.hidden) send(projectId, conn, true)
  })
  const onVisible = () => {
    const conn = events.conn()
    if (conn) send(projectId, conn, !document.hidden)
  }
  document.addEventListener('visibilitychange', onVisible)
  return () => {
    offConn()
    document.removeEventListener('visibilitychange', onVisible)
    // 离开页面（或换项目）：取消登记，没人看的项目服务端就不再算
    const conn = events.conn()
    if (conn) send(projectId, conn, false)
  }
}

export function useUeState(projectId: string | undefined) {
  const { events } = h()
  const state = useLoad<ProjectState | undefined>(
    () => (projectId ? pget<ProjectState>(projectId, 'state') : Promise.resolve(undefined)),
    [projectId],
  )
  const { setData } = state
  useEffect(() => {
    if (!projectId) return
    const w = watching.get(projectId) ?? { n: 0, stop: watch(projectId) }
    w.n++
    watching.set(projectId, w)
    const offEv = events.on('ue-state', (d) => {
      const e = d as { project?: string; state?: ProjectState }
      if (e?.project === projectId && e.state) setData(e.state)
    })
    return () => {
      offEv()
      if (--w.n > 0) return
      watching.delete(projectId)
      w.stop()
    }
  }, [projectId, events, setData])
  return state
}
