import { registerExternalMcp } from '../mcp-library/external.ts'
import { clientEntry, ENTRY_NAME } from './routes.ts'
import { ownerOf } from './clients.ts'
import type { Runtime } from './runtime.ts'

/**
 * 把「面板外的 Agent 接入」交给面板统一管（面板 ADR 0098 第 6 条）：设置 →「MCP」→ GPT 生图 的「在面板外使用」
 * 和插件页用的是面板同一个组件，一键接入、手动安装、撤销都在面板那边做；这里只管发凭据、撤销和接入方的状态。
 * 凭据和任务归属还是插件自己的 clients.json（独立主机也要读它）。
 */
export function registerGptImageExternal(rt: Runtime, hostScript: () => string) {
  return registerExternalMcp({
    source: 'plugin:gpt-image',
    name: ENTRY_NAME,
    clients: () => {
      const sessions = rt.endpoint.sessions()
      return rt.clients.all().map((x) => ({
        id: x.key,
        name: x.name,
        clis: x.clis,
        createdAt: x.createdAt,
        lastUsedAt: x.lastUsedAt,
        online: sessions.some((s) => s.client.id === x.key),
        running: rt.box.mine(ownerOf(x.key)).filter((j) => j.state === 'running').length,
      }))
    },
    issue: (name, clis) => {
      if (!hostScript()) throw new Error('插件包里没有独立主机脚本，重新安装插件试试')
      const rec = rt.clients.issue(name, clis)
      // 一个 CLI 只装一份：原来装着别的接入方的，从那个接入方的记录里去掉这个 CLI
      for (const other of rt.clients.all())
        if (other.key !== rec.key && other.clis.some((x) => clis.includes(x)))
          rt.clients.update(other.key, { clis: other.clis.filter((x) => !clis.includes(x)) })
      return { id: rec.key, name: rec.name, clis: rec.clis, createdAt: rec.createdAt }
    },
    server: (id) => (rt.clients.resolve(id) ? clientEntry(hostScript(), id) : undefined),
    setClis: (id, clis) => void rt.clients.update(id, { clis }),
    revoke: (id) => {
      const rec = rt.clients.revoke(id)
      if (!rec) return undefined
      rt.endpoint.drop(id)
      // 凭据没了结果也送不回去：它正在跑的任务一起取消，名额马上放出来
      for (const j of rt.box.mine(ownerOf(id))) if (j.state === 'running') rt.box.cancel(j.owner, j.id)
      return { id: rec.key, name: rec.name, clis: rec.clis }
    },
  })
}
