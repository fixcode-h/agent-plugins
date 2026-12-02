import net from 'node:net'
import { liveCards, type Card } from '../instances.ts'
import type { UeProject } from '../types.ts'
import { c } from '../util.ts'

/**
 * 扩展的实时事件（UEKit docs/protocol.md 第 3、6 节）：连编辑器的推送通道（TCP，一行一个 JSON）订阅
 * forge.* / gt.* 主题，收到就用面板的推送（ctx.pages.push）转给打开着 AssetForge / GameTest 页的网页，网页不轮询。
 * 一个项目一条连接，有页面在看才连；页面都关了就断开。编辑器重启了（名片换了）页面再登记一次时重连。
 */
// uelink.outliner：UELink 自己的大纲变化事件（Actor 页的世界大纲据此重读）；
// uelink.selection：编辑器选中变了（2.4，概览和对象 / 资源页的「跟随」）；uelink.luaErrors：有新 Lua 报错（2.4，报错页签重读）
// lua.snap：Lua 快照点命中（Lua 页「调试」页签实时显示）
export const EXT_TOPICS = [
  'forge.job',
  'forge.changed',
  'forge.reveal',
  'gt.job',
  'gt.record',
  // gt.flow：GameTest 1.9 流程图运行高亮（节点进出、循环换轮、守护触发）
  'gt.flow',
  // gt.pick / gt.watch：GameTest 1.10 连着游戏编辑（抓控件的实时画面和点到的控件、条件和字段此刻的结果）
  'gt.pick',
  'gt.watch',
  'uelink.outliner',
  'uelink.selection',
  'uelink.luaErrors',
  'lua.snap',
]

/** 推给网页的事件名：网页按 project 字段分项目 */
export const EXT_EVENT = 'uekit'

interface Link {
  conns: Set<string>
  /** 服务端自己要的事件（到达判断盯 gt.watch，uekit/arrival.ts）：没有页面开着也要连着 */
  subs: Map<string, (msg: Record<string, unknown>) => void>
  sock?: net.Socket
  /** 正在找名片、建连接：同一页面的几个组件几乎同时登记（GameTest 页有三处），不能各建一条 */
  connecting?: boolean
  pid?: number
  retry?: ReturnType<typeof setTimeout>
}

const links = new Map<string, Link>()
let closeHooked = false

function hookClose() {
  if (closeHooked) return
  closeHooked = true
  c().pages.onClose((conn) => {
    for (const [id, l] of links) {
      l.conns.delete(conn)
      if (!alive(l)) drop(id)
    }
  })
}

/** 还有谁在要这个项目的事件：页面或服务端订阅 */
const alive = (l: Link) => l.conns.size > 0 || l.subs.size > 0

function drop(id: string) {
  const l = links.get(id)
  if (!l) return
  if (l.retry) clearTimeout(l.retry)
  l.sock?.destroy()
  links.delete(id)
}

/** 推给登记了这个项目的网页；follow.ts 也用它转后台编辑器里作业的进度 */
export const pushExt = (id: string, data: Record<string, unknown>) => {
  const l = links.get(id)
  if (l?.conns.size) c().pages.push(EXT_EVENT, { project: id, ...data }, l.conns)
}

/** 同一项目开着几个编辑器时连最新启动的那个（协议第 1 节） */
async function streamCard(root: string): Promise<Card | undefined> {
  const cards = (await liveCards(root)).filter((x) => x.kind === 'editor' && x.stream)
  return cards.sort((a, b) => (a.startedAt < b.startedAt ? 1 : -1))[0]
}

async function connect(p: UeProject) {
  const l = links.get(p.id)
  if (!l || l.sock || l.connecting) return
  // 找名片要 await：以前几处登记同时进来时都过了上面的判断，各建一条连接，每个事件推两三遍
  // （用户 2026-11-19 报运行记录每步出现两次、画布上几个节点同时显示在跑）
  l.connecting = true
  let card: Card | undefined
  try {
    card = await streamCard(p.root)
  } finally {
    l.connecting = false
  }
  if (l.sock || links.get(p.id) !== l) return
  if (!card) {
    pushExt(p.id, { event: 'link', connected: false })
    // 页面开着时编辑器还没起来（GameTest 脚本列表读磁盘，不用编辑器也能进页面）：过一会儿再找名片。
    // 以前这里直接放弃，编辑器后来起来了也收不到录制、运行的推送，录制界面一直 0:00、停了也不知道（用户 2026-11-19 报）
    retryLater(p, l)
    return
  }
  const sock = net.createConnection({ host: '127.0.0.1', port: card.stream! })
  l.sock = sock
  l.pid = card.pid
  let buf = ''
  let first = true
  sock.setEncoding('utf8')
  sock.on('connect', () => {
    sock.write(`${JSON.stringify({ cmd: 'subscribe', protocol: 2, topics: EXT_TOPICS, token: card.token })}\n`)
  })
  sock.on('data', (chunk: string) => {
    // 已经被换掉的旧连接（编辑器换了、重连过）：不再转发，免得和新连接重复推
    if (l.sock !== sock) {
      sock.destroy()
      return
    }
    buf += chunk
    let i
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim()
      buf = buf.slice(i + 1)
      if (!line) continue
      let msg: Record<string, unknown>
      try {
        msg = JSON.parse(line) as Record<string, unknown>
      } catch {
        continue
      }
      if (first) {
        first = false
        if (msg.ok === false) {
          pushExt(p.id, { event: 'link', connected: false, error: String(msg.message ?? 'subscribe failed') })
          sock.destroy()
          return
        }
        pushExt(p.id, { event: 'link', connected: true, pid: card.pid })
        continue
      }
      if (typeof msg.event === 'string' && EXT_TOPICS.includes(msg.event)) {
        pushExt(p.id, msg)
        for (const fn of l.subs.values()) fn(msg)
      }
    }
  })
  const onEnd = () => {
    if (links.get(p.id)?.sock !== sock) return
    l.sock = undefined
    pushExt(p.id, { event: 'link', connected: false })
    // 编辑器关了或重启：页面还开着就过一会儿再找一次名片
    retryLater(p, l)
  }
  sock.on('error', onEnd)
  sock.on('close', onEnd)
}

/** 页面还开着就 5 秒后再连一次（找名片是读本机文件，不打扰编辑器）；页面都关了时 drop 会清掉定时器 */
function retryLater(p: UeProject, l: Link) {
  if (!alive(l) || l.retry || links.get(p.id) !== l) return
  l.retry = setTimeout(() => {
    l.retry = undefined
    void connect(p)
  }, 5000)
}

/**
 * 页面登记要看这个项目的扩展事件（每次连上面板推送都要登记一次）。返回现在连没连上，
 * 编辑器换了（pid 不同）就重连
 */
export async function watch(p: UeProject, conn: string) {
  hookClose()
  if (!conn || !c().pages.open(conn)) return { connected: false }
  let l = links.get(p.id)
  if (!l) {
    l = { conns: new Set(), subs: new Map() }
    links.set(p.id, l)
  }
  l.conns.add(conn)
  const card = await streamCard(p.root)
  if (l.sock && card?.pid !== l.pid) {
    l.sock.destroy()
    l.sock = undefined
  }
  if (!l.sock) await connect(p)
  return { connected: !!l.sock, pid: l.pid }
}

/**
 * 服务端订阅这个项目的扩展事件（到达判断盯 gt.watch）：没有页面开着也连推送通道，返回取消订阅的函数。
 * 编辑器重启时和页面一样 5 秒后重连；取消后没人要了就断开
 */
export async function listen(p: UeProject, key: string, fn: (msg: Record<string, unknown>) => void) {
  let l = links.get(p.id)
  if (!l) {
    l = { conns: new Set(), subs: new Map() }
    links.set(p.id, l)
  }
  l.subs.set(key, fn)
  if (!l.sock) await connect(p)
  return () => {
    const now = links.get(p.id)
    if (!now) return
    now.subs.delete(key)
    if (!alive(now)) drop(p.id)
  }
}

export function stopAllStreams() {
  for (const id of [...links.keys()]) drop(id)
}
