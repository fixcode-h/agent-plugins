import { createHash, randomUUID } from 'node:crypto'
import http from 'node:http'
import type { Socket } from 'node:net'
import type { ImageJob, JobPhase } from '../../shared/gpt-image/types.ts'
import { WsConn } from './ws.ts'

/**
 * 扩展和插件之间的本机服务（照搬用户给的 ChatGPT Image Bridge 的「主机」部分，搬进面板进程）：
 * 只听 127.0.0.1，浏览器扩展用 WebSocket 连上来，插件把生图任务交给它，扩展在 ChatGPT 页签里填提示词、等图、取回原图。
 *
 * 和原版的差别：
 * - 不再有 peer 模式和本机消息程序（native host）：面板进程常驻，一个面板只有一个主机，扩展直接连它；
 * - 连接要带配对令牌（扩展目录里的 pairing.json，见 extension-files.ts）：原版只看 Origin，Origin 能伪造；
 * - 并发上限、空闲页签自动关闭由插件设置决定，连上时发给扩展（原版在扩展弹窗里设）；
 * - 任务按面板对话（taskId）记，状态变化推给面板页面（onChange），不再开 /status、/events。
 */

const RESUME_GRACE_MS = 30_000 // 扩展断线（重新加载 / 后台被回收）后，等它重连续接任务的时间
const IDLE_MS = 180_000 // 这么久没有任何进度就判扩展失联（扩展生成时每 5 秒有心跳）

export class BridgeError extends Error {
  constructor(
    message: string,
    public code?: string,
  ) {
    super(message)
  }
}

export const cancelError = () => new BridgeError('任务已取消', 'cancelled')

export interface ExtInfo {
  version?: string
  userAgent?: string
}

export interface HostOptions {
  port: number
  token: string
  maxParallel: () => number
  workerIdleMin: () => number
  /** 扩展没连上、要等它时：按设置打开浏览器（两分钟内最多一次由调用方控制） */
  onNeedBrowser?: () => void
  /** 扩展连上 / 断开 / 任务变化：推给面板页面 */
  onChange: (what: 'status' | 'jobs') => void
  /** 插件带的扩展版本：连上时告诉扩展，扩展发现自己旧了就重新加载（插件升级时已把新文件覆盖到扩展目录） */
  bundledVersion: () => string
  log: (msg: string, data?: Record<string, unknown>) => void
  /** 谁在当主机：面板里的插件，或面板没开时的独立主机（GET / 回给探测的一方，见 standalone/） */
  role?: 'panel' | 'standalone'
  /** 同一端口上的其他 HTTP 请求（面板外的 MCP 入口 /mcp、交接 /handover）：处理了返回 true */
  http?: (req: http.IncomingMessage, res: http.ServerResponse) => boolean
}

interface Pending {
  resolve: (d: any) => void
  reject: (e: Error) => void
  onProgress: (m: string, d: Record<string, any>) => void
  orphanTimer?: ReturnType<typeof setTimeout>
}

export interface RunOpts {
  timeoutMs: number
  taskId: string
  summary: string
  edit?: boolean
  onProgress?: (message: string, job: ImageJob) => void
  signal?: AbortSignal
  /** 额度熔断期间也试（用户确认额度恢复了） */
  ignoreQuota?: boolean
  /** 谁发起的（显示名）：交给扩展，页签标题和弹窗里按它显示 */
  clientName?: string
  /** 主机重启后续接：扩展手上还在跑的这个任务不再重发，直接等它的结果 */
  adoptId?: string
  /** 交给扩展的任务 id 定下来时（记进任务箱，主机重启后据此续接） */
  onHostJob?: (id: string) => void
}

/** 阶段 → 总进度（0–100）：排队 0、准备 2、发送 5、生成 5–95（按 ChatGPT 页面上的百分比）、取图 96、完成 100 */
export function overallPercent(d: { phase?: JobPhase; percent?: number | null }) {
  switch (d.phase) {
    case 'prepare':
      return 2
    case 'send':
      return 5
    case 'generate':
      return d.percent != null ? 5 + Math.min(100, d.percent) * 0.9 : 5
    case 'fetch':
      return 96
    case 'done':
      return 100
    default:
      return 0
  }
}

/** 从额度提示里估计多久后恢复：「3 小时」「45 分钟」「下午 3:45」「after 12:30 PM」；认不出按 10 分钟 */
export function parseRetryMs(text: string, now = new Date()) {
  const t = String(text || '')
  let ms = 0
  let m = /(\d+(?:\.\d+)?)\s*(小时|hours?|hrs?)/i.exec(t)
  if (m) ms += Number(m[1]) * 3600_000
  m = /(\d+)\s*(分钟|minutes?|mins?)/i.exec(t)
  if (m) ms += Number(m[1]) * 60_000
  if (ms) return ms
  m = /(上午|下午|晚上|AM|PM)?\s*(\d{1,2})[:：](\d{2})\s*(AM|PM)?/i.exec(t)
  if (m) {
    let h = Number(m[2])
    const ap = String(m[1] || m[4] || '').toUpperCase()
    if ((ap === 'PM' || ap === '下午' || ap === '晚上') && h < 12) h += 12
    if ((ap === 'AM' || ap === '上午') && h === 12) h = 0
    const d = new Date(now)
    d.setHours(h, Number(m[3]), 0, 0)
    if (d.getTime() <= now.getTime()) d.setDate(d.getDate() + 1)
    return d.getTime() - now.getTime()
  }
  return 10 * 60_000
}

/** 对话链接（或 /c/<id>）→ 对话 id；不是对话链接返回 undefined */
export function convIdOf(url?: string) {
  if (!url) return undefined
  const m = /\/c\/([\w-]+)\/?(?:[?#]|$)/.exec(String(url))
  return m ? m[1] : undefined
}

/** 任务所在通道：同一对话里的任务排队（ChatGPT 一个对话生成时不能再发消息），新对话不排队 */
export function laneOf(p: { newChat?: boolean; conversationUrl?: string; tabId?: number; site?: string }) {
  // Dot 只有一条对话，小美一次做一件事：走 Dot 的任务都排一队
  if (p.site === 'dot') return 'dot'
  // Gemini 用同一个页签，一次只显示一个对话：都排一队
  if (p.site === 'gemini') return 'gemini'
  if (p.newChat) return undefined
  const cid = convIdOf(p.conversationUrl)
  if (cid) return 'conv:' + cid
  if (p.tabId) return 'tab:' + p.tabId
  return 'default'
}

function abortable<T>(p: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return p
  if (signal.aborted) return Promise.reject(cancelError())
  return new Promise((resolve, reject) => {
    const on = () => reject(cancelError())
    signal.addEventListener('abort', on, { once: true })
    p.then(
      (v) => (signal.removeEventListener('abort', on), resolve(v)),
      (e) => (signal.removeEventListener('abort', on), reject(e)),
    )
  })
}

export class BridgeHost {
  private server?: http.Server
  extension: WsConn | null = null
  extInfo: ExtInfo = {}
  listenError = ''
  private pending = new Map<string, Pending>()
  private lanes = new Map<string, Promise<void>>()
  running = 0
  private slotWaiters: (() => void)[] = []
  private extWaiters: ((c: WsConn) => void)[] = []
  jobs: ImageJob[] = []
  quota?: { until: number; text: string }
  /** 扩展 hello 里报还在跑、但这边没人在等的任务（主机重启前交出去的）：等续接的人来认领 */
  private adoptable = new Map<string, number>()
  /** 没人在等的任务结果（续接的人还没来）：先存着，10 分钟内来认领 */
  private orphans = new Map<string, { at: number; msg: any }>()
  private helloAt = 0
  private helloWaiters: (() => void)[] = []
  /** 正在把端口交给别的主机：不接新任务，手上的做完就关（独立主机让给面板时） */
  draining = false
  private idleWaiters: (() => void)[] = []
  /** 端口被独立主机占着、正在等它交接（面板后开时）：新任务先等这个，不直接报「本机服务没起来」 */
  portWait?: Promise<unknown>

  constructor(private o: HostOptions) {}

  get listening() {
    return !!this.server?.listening
  }

  listen() {
    return new Promise<void>((resolve) => {
      const srv = http.createServer((req, res) => {
        if (this.o.http?.(req, res)) return
        // 只给扩展探一下端口上是不是这个服务（对着没人听的端口建 WebSocket，Chrome 会记成扩展错误）
        const origin = req.headers.origin
        if (origin && !/^(chrome|moz)-extension:\/\//.test(origin)) {
          res.writeHead(403).end()
          return
        }
        res.writeHead(200, { 'content-type': 'application/json' }).end(
          JSON.stringify({
            name: 'agent-panel-gpt-image',
            role: this.o.role ?? 'panel',
            mcp: true,
            pid: process.pid,
          }),
        )
      })
      srv.on('upgrade', (req, socket) => this.onUpgrade(req, socket as Socket))
      srv.once('error', (e: NodeJS.ErrnoException) => {
        this.listenError =
          e.code === 'EADDRINUSE'
            ? `端口 ${this.o.port} 被别的程序占了（以前单独装的 ChatGPT Image Bridge 也用过这类端口）：在插件参数里换一个端口`
            : e.message
        this.o.log('本机服务没起来', { port: this.o.port, error: e.message })
        this.o.onChange('status')
        resolve()
      })
      srv.listen(this.o.port, '127.0.0.1', () => {
        this.server = srv
        this.listenError = ''
        this.o.log('本机服务在听', { port: this.o.port })
        resolve()
      })
    })
  }

  close() {
    for (const [, p] of this.pending) p.reject(new BridgeError('GPT 生图插件关掉或重启了，任务中断', 'cancelled'))
    this.pending.clear()
    try {
      this.extension?.close()
    } catch {
      // 已经断了
    }
    this.server?.close()
    this.server = undefined
  }

  private onUpgrade(req: http.IncomingMessage, socket: Socket) {
    const reject = (code: number, text: string) =>
      socket.end(`HTTP/1.1 ${code} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`)
    const url = new URL(req.url ?? '/', 'http://x')
    const origin = String(req.headers.origin ?? '')
    const key = req.headers['sec-websocket-key']
    if (String(req.headers.upgrade).toLowerCase() !== 'websocket' || !key) return reject(400, 'Bad Request')
    // 只认浏览器扩展，而且要带配对令牌：令牌只写在插件放出来的扩展目录里，别的扩展、网页拿不到
    if (!/^(chrome|moz)-extension:\/\//.test(origin) || url.searchParams.get('token') !== this.o.token)
      return reject(403, 'Forbidden')
    const accept = createHash('sha1')
      .update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
      .digest('base64')
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
    )
    const conn = new WsConn(socket)
    this.extension?.close()
    this.extension = conn
    this.helloAt = 0
    conn.on('message', (m: string) => this.onExtMessage(m))
    conn.on('close', () => {
      if (this.extension !== conn) return
      this.extension = null
      this.o.log('浏览器扩展断开')
      this.o.onChange('status')
      // 先不判失败：扩展重连时在 hello 里报它还在跑（或续接上）的任务，宽限期内没报的才判失败
      for (const [id, p] of this.pending) {
        if (p.orphanTimer) continue
        p.orphanTimer = setTimeout(() => {
          if (this.pending.get(id) !== p) return
          this.pending.delete(id)
          p.reject(new BridgeError('浏览器扩展断开了（浏览器关了或扩展被重新加载），任务没能续接'))
        }, RESUME_GRACE_MS)
      }
    })
    const waiters = this.extWaiters
    this.extWaiters = []
    waiters.forEach((w) => w(conn))
  }

  /** 让扩展重新加载自己（插件页「刷新扩展」）；没连上返回 false */
  reloadExtension() {
    if (!this.extension) return false
    this.extension.send({ type: 'reload' })
    return true
  }

  /** 并发上限、空闲页签自动关闭发给扩展（连上时和设置改了时） */
  sendConfig() {
    this.extension?.send({ type: 'config', maxParallel: this.o.maxParallel(), workerIdleMin: this.o.workerIdleMin() })
    this.pumpSlots()
  }

  private onExtMessage(m: string) {
    let msg: any
    try {
      msg = JSON.parse(m)
    } catch {
      return
    }
    if (msg.type === 'ping') return this.extension?.send({ type: 'pong', t: msg.t })
    if (msg.type === 'hello') {
      this.extInfo = { version: String(msg.version ?? ''), userAgent: String(msg.userAgent ?? '') }
      this.o.log('浏览器扩展已连上', { version: this.extInfo.version })
      this.extension?.send({ type: 'welcome', version: this.o.bundledVersion(), role: this.o.role ?? 'panel' })
      this.sendConfig()
      const keep = new Set<string>(msg.resume || [])
      // 这边没人在等的（主机重启前交出去的）：记下来等续接的人认领
      for (const id of keep) if (!this.pending.has(id)) this.adoptable.set(id, Date.now())
      this.helloAt = Date.now()
      const hw = this.helloWaiters
      this.helloWaiters = []
      hw.forEach((w) => w())
      for (const [id, p] of this.pending) {
        if (!p.orphanTimer) continue
        clearTimeout(p.orphanTimer)
        p.orphanTimer = undefined
        if (keep.has(id)) continue
        this.pending.delete(id)
        p.reject(new BridgeError('浏览器扩展重启了，任务在发出提示词之前中断，请重试'))
      }
      this.o.onChange('status')
      return
    }
    const p = this.pending.get(msg.id)
    if (!p) {
      // 主机重启前交出去的任务出结果了、续接的人还没来：先存着
      if (msg.type === 'result' && msg.id) {
        this.orphans.set(String(msg.id), { at: Date.now(), msg })
        for (const [k, v] of this.orphans) if (Date.now() - v.at > 600_000) this.orphans.delete(k)
      }
      return
    }
    if (msg.type === 'progress') p.onProgress(String(msg.message ?? ''), msg.data || {})
    else if (msg.type === 'result') {
      this.pending.delete(msg.id)
      if (msg.ok) p.resolve(msg.data)
      else p.reject(new BridgeError(String(msg.error || '未知错误'), msg.code))
    }
  }

  /** 等结果：idleMs > 0 时这么久没有任何进度就判扩展失联 */
  private track(id: string, timeoutMs: number, onProgress: Pending['onProgress'], idleMs = 0) {
    return new Promise<any>((resolve, reject) => {
      let idle: ReturnType<typeof setTimeout> | undefined
      const clear = () => {
        queueMicrotask(() => this.checkIdle())
        clearTimeout(hard)
        clearTimeout(idle)
        clearTimeout(entry.orphanTimer)
      }
      const fail = (text: string) => {
        this.pending.delete(id)
        clear()
        reject(new BridgeError(text))
      }
      const hard = setTimeout(() => fail(`等待超时（${Math.round(timeoutMs / 1000)} 秒）`), timeoutMs)
      const bump = () => {
        if (!idleMs) return
        clearTimeout(idle)
        idle = setTimeout(() => fail(`浏览器扩展 ${Math.round(idleMs / 1000)} 秒没有任何进度，判定失联`), idleMs)
      }
      const entry: Pending = {
        onProgress: (m, d) => (bump(), onProgress(m, d)),
        resolve: (d) => (clear(), resolve(d)),
        reject: (e) => (clear(), reject(e)),
      }
      bump()
      this.pending.set(id, entry)
    })
  }

  /** 同一对话的任务排队：ready 轮到自己时完成，leave 离开通道（中途取消也要调） */
  private enterLane(key?: string) {
    if (!key) return { ready: Promise.resolve(), leave: () => {} }
    const prev = this.lanes.get(key) ?? Promise.resolve()
    let release!: () => void
    const mine = new Promise<void>((r) => (release = r))
    const tail = prev.then(() => mine)
    this.lanes.set(key, tail)
    return {
      ready: prev,
      leave: () => {
        release()
        if (this.lanes.get(key) === tail) this.lanes.delete(key)
      },
    }
  }

  private acquireSlot(signal?: AbortSignal) {
    if (signal?.aborted) return Promise.reject(cancelError())
    if (this.running < this.o.maxParallel()) {
      this.running++
      return Promise.resolve()
    }
    // 名额直接转交，running 不变
    return new Promise<void>((resolve, reject) => {
      const w = () => (signal?.removeEventListener('abort', onAbort), resolve())
      const onAbort = () => {
        this.slotWaiters = this.slotWaiters.filter((x) => x !== w)
        reject(cancelError())
      }
      signal?.addEventListener('abort', onAbort, { once: true })
      this.slotWaiters.push(w)
    })
  }

  private releaseSlot() {
    // 上限调低后先让 running 降下来
    const w = this.running <= this.o.maxParallel() ? this.slotWaiters.shift() : undefined
    if (w) w()
    else this.running--
  }

  private pumpSlots() {
    while (this.slotWaiters.length && this.running < this.o.maxParallel()) {
      this.running++
      this.slotWaiters.shift()!()
    }
  }

  waitExtension(ms: number, openBrowser: boolean): Promise<WsConn> {
    if (this.extension) return Promise.resolve(this.extension)
    if (!this.listening) return Promise.reject(new BridgeError(this.listenError || 'GPT 生图插件的本机服务没起来'))
    // 等几秒还没连上（浏览器没开）就按设置打开浏览器
    if (openBrowser) setTimeout(() => !this.extension && this.o.onNeedBrowser?.(), 4000)
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.extWaiters = this.extWaiters.filter((w) => w !== done)
        reject(
          new BridgeError(
            `浏览器扩展没有连上来（等了 ${ms / 1000} 秒）。请确认：1) Chrome / Edge 开着；2) 已经在 设置 → 插件 → GPT 生图 里点「安装到浏览器」装好扩展并启用；` +
              '3) 扩展图标上显示 ON。扩展没装时先告诉用户去装，不要反复重试',
            'no-extension',
          ),
        )
      }, ms)
      const done = (c: WsConn) => (clearTimeout(timer), resolve(c))
      this.extWaiters.push(done)
    })
  }

  /** 等扩展连上并报完 hello（续接要先知道扩展手上还有哪些任务） */
  private async waitHello(ms: number, signal?: AbortSignal) {
    await abortable(this.waitExtension(ms, true), signal)
    if (this.helloAt) return
    await abortable(
      new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new BridgeError('浏览器扩展连上了但没有报到，任务没能续接')), 10_000)
        this.helloWaiters.push(() => (clearTimeout(timer), resolve()))
      }),
      signal,
    )
  }

  /** 认领主机重启前交出去的任务：扩展还在跑就接着等，已经出结果的直接拿走；都不是说明任务丢了 */
  private async adopt(id: string, timeoutMs: number, report: Pending['onProgress'], signal?: AbortSignal) {
    await this.waitHello(45_000, signal)
    const done = this.orphans.get(id)
    if (done) {
      this.orphans.delete(id)
      if (done.msg.ok) return done.msg.data
      throw new BridgeError(String(done.msg.error || '未知错误'), done.msg.code)
    }
    if (!this.adoptable.has(id))
      throw new BridgeError('主机重启时这个任务中断了，浏览器扩展里也没有它：重新调用生图', 'interrupted')
    this.adoptable.delete(id)
    report('主机重启后续接任务，继续等图', { phase: 'generate' })
    const onAbort = () => this.extension?.send({ type: 'cancel', id })
    signal?.addEventListener('abort', onAbort, { once: true })
    try {
      return await this.track(id, timeoutMs + 600_000, report, IDLE_MS)
    } finally {
      signal?.removeEventListener('abort', onAbort)
    }
  }

  /** 手上的任务都做完（交接端口前等它） */
  idle(): Promise<void> {
    if (!this.running && !this.pending.size && !this.slotWaiters.length) return Promise.resolve()
    return new Promise((r) => this.idleWaiters.push(r))
  }

  private checkIdle() {
    if (this.running || this.pending.size || this.slotWaiters.length) return
    const w = this.idleWaiters
    this.idleWaiters = []
    w.forEach((f) => f())
  }

  /** 不排队的小操作（status）：等扩展连上、交给它、等结果 */
  async call(op: string, payload: Record<string, unknown>, timeoutMs = 30_000) {
    const ext = await this.waitExtension(5000, false)
    const id = randomUUID()
    const p = this.track(id, timeoutMs, () => {})
    ext.send({ type: 'job', id, op, payload: { ...payload, timeoutMs } })
    return p
  }

  /** 生图任务：同一对话排队、不同对话并发；总进度只增不减，变化推给面板页面 */
  async generate(payload: Record<string, any>, o: RunOpts): Promise<any> {
    const lane = laneOf(payload)
    const job: ImageJob = {
      id: o.adoptId || randomUUID(),
      taskId: o.taskId,
      ...(o.clientName ? { client: o.clientName } : {}),
      summary: o.summary,
      edit: !!o.edit,
      state: 'queued',
      queuedAt: Date.now(),
      overall: 0,
      phase: 'queued',
      conversationId: convIdOf(payload.conversationUrl),
    }
    const report = (message: string, d: Record<string, any> = {}) => {
      job.overall = Math.max(job.overall, overallPercent(d))
      if (d.phase) job.phase = d.phase
      job.message = message
      if (d.percent != null) job.percent = d.percent
      job.stale = !!d.percentStale
      this.o.onChange('jobs')
      o.onProgress?.(message, job)
    }
    this.jobs.push(job)
    this.o.onChange('jobs')
    o.onHostJob?.(job.id)
    let leaveLane = () => {}
    let slot = false
    const signal = o.signal
    try {
      if (!this.listening && this.portWait) {
        report('等面板外的独立生图主机做完手上的任务、把端口交给面板', { phase: 'queued' })
        await abortable(this.portWait, signal)
      }
      if (lane && this.lanes.has(lane))
        report('排队中：这个对话里还有任务在生成（一个对话同时只能生成一张）', { phase: 'queued' })
      const ln = this.enterLane(lane)
      leaveLane = ln.leave
      await abortable(ln.ready, signal)
      if (this.running >= this.o.maxParallel())
        report(`排队中：已有 ${this.running} 个对话在同时生成（上限 ${this.o.maxParallel()}）`, { phase: 'queued' })
      await this.acquireSlot(signal)
      slot = true
      // 额度熔断：刚有任务报了额度受限，在预计恢复前直接报错，不再去页面上白等
      if (payload.site !== 'gemini' && this.quota && this.quota.until > Date.now() && !o.ignoreQuota) {
        const min = Math.ceil((this.quota.until - Date.now()) / 60_000)
        throw new BridgeError(
          `ChatGPT 生图额度或频率受限，约 ${min} 分钟后恢复（${this.quota.text.slice(0, 200)}）。告诉用户预计恢复时间，不要反复重试；用户确认额度恢复后才传 ignore_quota: true`,
          'quota-wait',
        )
      }
      job.state = 'running'
      job.startedAt = Date.now()
      if (o.adoptId) {
        const data = await this.adopt(o.adoptId, o.timeoutMs, report, signal)
        this.quota = undefined
        return data
      }
      report('等待浏览器扩展', { phase: 'prepare' })
      const ext = await abortable(this.waitExtension(45_000, true), signal)
      // 扩展内部有自己的超时；这里按「多久没进度」判失联，另设一个宽松的总上限
      const p = this.track(job.id, o.timeoutMs + 600_000, report, IDLE_MS)
      ext.send({
        type: 'job',
        id: job.id,
        op: 'generate',
        payload: { ...payload, timeoutMs: o.timeoutMs, ...(o.clientName ? { client: o.clientName } : {}) },
      })
      // 已经交给扩展后取消：通知扩展停下（它会点 ChatGPT 的「停止」并释放页签），结果以扩展回报为准
      const onAbort = () => {
        report('正在取消')
        this.extension?.send({ type: 'cancel', id: job.id })
      }
      if (signal?.aborted) onAbort()
      else signal?.addEventListener('abort', onAbort, { once: true })
      let data: any
      try {
        data = await p
      } finally {
        signal?.removeEventListener('abort', onAbort)
      }
      this.quota = undefined
      return data
    } catch (e) {
      // 扩展报额度受限：记下预计恢复时间，之后的任务直接报错（熔断），有一次成功就解除
      if (e instanceof BridgeError && e.code === 'quota') {
        this.quota = { until: Date.now() + parseRetryMs(e.message), text: e.message }
        this.o.onChange('status')
      }
      throw e
    } finally {
      if (slot) this.releaseSlot()
      leaveLane()
      this.jobs = this.jobs.filter((j) => j !== job)
      this.o.onChange('jobs')
      this.checkIdle()
    }
  }
}
