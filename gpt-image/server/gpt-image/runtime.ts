/**
 * 主机的整套部件：本机服务（扩展连它）+ 生图服务 + 对话归属 + 任务箱 + 接入方 + 面板外的 MCP 入口（/mcp）。
 * 面板里的插件（index.ts）和面板没开时的独立主机（standalone/main.ts）都用这一份，只差谁来当主机（role）。
 *
 * 同一时间只有一个主机占着端口（扩展只能连一个）：
 * - 面板开着：面板当主机；
 * - 面板没开：外部 Agent 的接入程序（standalone 的 stdio 部分）拉起独立主机；
 * - 面板后开：发现端口被独立主机占着就请它交接（POST /handover），独立主机不再接新任务、手上的做完就退出，面板接过端口。
 * 两边读写同一个数据目录（接入方、对话归属、任务箱），所以交接后接入方的对话和没取走的结果都还在。
 */
import http from 'node:http'
import path from 'node:path'
import type { McpTool } from '../../../sdk/server.ts'
import { createMcpHttpEndpoint, type EndpointClient } from '../plugins/mcp-endpoint/http.ts'
import { ClientRegistry, ownerOf } from './clients.ts'
import { ConvBook, convUrl } from './convs.ts'
import { DotMemo } from './dot-route.ts'
import { BridgeHost, type HostOptions } from './host.ts'
import { JobBox, type BoxJob } from './jobs.ts'
import { createService, type CallEnv } from './service.ts'
import { gptImageTools } from './tools.ts'

export const CLIENT_HEADER = 'x-gptimage-client'
export const CWD_HEADER = 'x-gptimage-cwd'
export const TOKEN_HEADER = 'x-gptimage-token'

export interface RuntimeOptions {
  role: 'panel' | 'standalone'
  dataDir: string
  port: number
  token: string
  config: () => Record<string, unknown>
  bundledVersion: () => string
  /** 面板对话默认存哪（面板外的接入方由这里自己算） */
  panelOutDir?: (taskId: string, cwd: string) => string
  openBrowser?: (url: string) => void
  log: (msg: string, data?: Record<string, unknown>) => void
  onChange?: (what: 'status' | 'jobs' | 'clients') => void
  /** 独立主机：交接完（手上的做完、记录写好）时调，由它退出进程 */
  onHandedOver?: () => void
}

/** 插件参数里的数字，越界按默认 */
export const numOf = (cfg: Record<string, unknown>, k: string, def: number) => {
  const v = Number(cfg[k])
  return Number.isFinite(v) ? v : def
}

export function createRuntime(o: RuntimeOptions) {
  const cfg = o.config
  let lastOpen = 0
  const maxParallel = () => Math.min(Math.max(Math.round(numOf(cfg(), 'maxParallel', 5)), 1), 8)
  let handing = false
  const hostOpts: HostOptions = {
    port: o.port,
    token: o.token,
    role: o.role,
    maxParallel,
    workerIdleMin: () => Math.max(0, numOf(cfg(), 'workerIdleMin', 30)),
    bundledVersion: o.bundledVersion,
    // 扩展没连上：浏览器多半没开，按设置打开 ChatGPT（两分钟内最多一次，免得一排任务开一排窗口）
    onNeedBrowser: () => {
      if (cfg().autoOpen === false || Date.now() - lastOpen < 120_000) return
      lastOpen = Date.now()
      o.openBrowser?.('https://chatgpt.com/')
    },
    onChange: (what) => o.onChange?.(what),
    log: o.log,
    http: (req, res) => route(req, res),
  }
  const host = new BridgeHost(hostOpts)
  const convs = new ConvBook(o.dataDir)
  const clients = new ClientRegistry(o.dataDir)
  const box = new JobBox(o.dataDir, () => o.onChange?.('jobs'))
  const service = createService({
    host,
    convs,
    bundledVersion: o.bundledVersion,
    transparentMode: () => (cfg().transparentMode === 'green' ? 'green' : 'native'),
    config: cfg,
    dotMemo: new DotMemo(o.dataDir),
  })

  /** 默认存哪：插件参数「保存目录」（相对路径按调用方的工作目录算）；空时面板对话存对话目录，接入方存插件数据目录 */
  const outDirFor = (owner: string, cwd: string) => {
    const set = String(cfg().outDir ?? '').trim()
    if (set) return path.isAbsolute(set) ? set : path.resolve(cwd || process.cwd(), set)
    if (owner.startsWith('ext:')) return path.join(o.dataDir, 'outputs', owner.slice(4))
    return o.panelOutDir?.(owner, cwd) ?? path.join(o.dataDir, 'outputs', owner)
  }

  /** 给 Agent 的状态：在插件状态之外问扩展要页签（登录没有、忙不忙），加上这个调用方开过的 ChatGPT 对话 */
  async function agentStatus(owner: string) {
    const mine = convs.list(owner)
    const connected = !!host.extension
    const out: Record<string, unknown> = {
      ok: host.listening && connected,
      connected,
      ...(host.listenError ? { error: host.listenError } : {}),
      host: o.role,
      extVersion: connected ? host.extInfo.version : undefined,
      bundledVersion: o.bundledVersion(),
      maxParallel: maxParallel(),
      running: host.running,
      queued: host.jobs.filter((j) => j.state === 'queued').length,
      ...(host.quota && host.quota.until > Date.now()
        ? {
            quota: {
              minutesLeft: Math.ceil((host.quota.until - Date.now()) / 60_000),
              text: host.quota.text.slice(0, 200),
            },
          }
        : {}),
      outDir: outDirFor(owner, ''),
      conversations: mine.list.map((c) => ({
        id: c.id,
        url: convUrl(c.id),
        label: c.label,
        jobs: c.jobs,
        ...(c.id === mine.current ? { current: true } : {}),
      })),
    }
    const notes: string[] = []
    if (!host.listening)
      notes.push('插件的本机服务没起来：请用户在 设置 → 插件 → GPT 生图 里看原因（多半是端口被占，换一个端口）')
    else if (!connected)
      notes.push(
        '浏览器扩展没连上：请用户在 设置 → 插件 → GPT 生图 点「安装到浏览器」装好扩展，并保持 Chrome / Edge 开着',
      )
    else {
      try {
        const st = (await host.call('status', {}, 20_000)) as { tabs?: any[] }
        out.tabs = (st.tabs ?? []).map((t) => ({
          id: t.id,
          conversation: /\/c\/([\w-]+)/.exec(String(t.url))?.[1],
          ...(t.active ? { visible: true } : {}),
          ...(t.worker ? { worker: true } : {}),
          ...(t.client ? { client: t.client } : {}),
          state: t.probe?.ok
            ? !t.probe.composer
              ? '没有输入框（可能没登录）'
              : t.job
                ? '任务进行中'
                : t.probe.generating
                  ? '正在回复'
                  : '空闲'
            : `探测失败：${t.probe?.error || (t.discarded ? '页签被浏览器休眠' : '未知')}`,
        }))
        if (!(st.tabs ?? []).length) notes.push('没有 ChatGPT 页签：生图时扩展会在后台自动开一个')
      } catch (e) {
        notes.push(`问扩展要页签失败：${(e as Error).message}`)
      }
      const ev = host.extInfo.version
      if (ev && o.bundledVersion() && ev !== o.bundledVersion())
        notes.push(`扩展 v${ev} 不是插件带的 v${o.bundledVersion()}：手上的任务跑完后会自己重新加载`)
    }
    if (notes.length) out.notes = notes
    return out
  }

  const deps = { service, status: agentStatus, outDir: outDirFor, box }
  const externalTools = (c: EndpointClient): McpTool[] =>
    gptImageTools(deps, { taskId: ownerOf(c.id), cwd: c.meta?.cwd ?? '', client: c.name })

  const instructions = (c: EndpointClient) =>
    `你经 Agent 面板的 GPT 生图插件接入，身份「${c.name}」。用用户浏览器里已登录的 ChatGPT 网页生图、改图：` +
    `先把需求拆成需求单再调 gptimage_generate：有技能 gpt-image 就照它做，没有就按参数说明逐项填，不要把用户的原话直接当画面。` +
    `工具最多等 45 秒，没出图返回任务号（state: running），再用 gptimage_status action=wait job=<任务号> 取结果。` +
    `你只能在自己开过的 ChatGPT 对话里发消息，结果也只回给你。`

  const endpoint = createMcpHttpEndpoint({
    serverInfo: { name: 'agent-panel-gpt-image', version: o.bundledVersion() || '1' },
    identify: (h) => {
      const key = String(h[CLIENT_HEADER] ?? '').trim()
      if (!key)
        return {
          error:
            '缺少接入凭据：在 Agent 面板 设置 → 插件 → GPT 生图 →「接入其他 Agent」里接入这个 Agent（会把凭据写进它的 MCP 配置）',
        }
      const c = clients.resolve(key)
      if (!c)
        return {
          error: '这个接入凭据已被撤销或不存在：在 Agent 面板 设置 → 插件 → GPT 生图 →「接入其他 Agent」里重新接入',
          status: 403,
        }
      clients.touch(key)
      const cwd = String(h[CWD_HEADER] ?? '')
      return { client: { id: c.key, name: c.name, ...(cwd ? { meta: { cwd: decodeURIComponent(cwd) } } : {}) } }
    },
    instructions,
    tools: externalTools,
    busy: () => (handing ? '生图主机正在交给 Agent 面板，几秒后重试' : undefined),
    call: (tool, args, ctx) =>
      tool.call(args, {
        taskId: ownerOf(ctx.client.id),
        callId: ctx.callId,
        signal: ctx.signal,
        progress: (text: string) => {
          const m = /^(\d+)%/.exec(text)
          ctx.progress(text, m ? Number(m[1]) : undefined)
        },
      } as never),
    onSession: () => o.onChange?.('clients'),
  })
  const flush = setInterval(() => clients.flush(), 30_000)
  flush.unref?.()

  /** 同一端口上的 HTTP：/mcp 给面板外的 Agent，/handover 给后开的面板请独立主机让出端口 */
  function route(req: http.IncomingMessage, res: http.ServerResponse) {
    const url = new URL(req.url ?? '/', 'http://x')
    if (url.pathname === '/mcp') {
      void endpoint.handle(req, res).catch((e) => {
        o.log('外部 MCP 请求出错', { error: (e as Error).message })
        if (!res.headersSent) res.writeHead(500).end()
      })
      return true
    }
    if (url.pathname === '/handover' && req.method === 'POST') {
      if (req.headers[TOKEN_HEADER] !== o.token || req.headers.origin) {
        res.writeHead(403).end()
        return true
      }
      res.writeHead(202, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: true, role: o.role }))
      void handOver()
      return true
    }
    return false
  }

  /** 交出端口：不再接新任务，手上的（包括任务箱里在等的批量）做完、记录写好再关 */
  async function handOver() {
    if (handing || o.role !== 'standalone') return
    handing = true
    host.draining = true
    o.log('面板要接管端口：做完手上的任务就退出', { running: box.running().length })
    while (box.running().length) await new Promise((r) => setTimeout(r, 1000))
    await host.idle()
    box.saveNow()
    clients.flush()
    close()
    o.onHandedOver?.()
  }

  /** 当上主机后：接过任务箱，扩展手上还在跑的接着等（不重发、不重复耗额度） */
  function restoreJobs() {
    box.load()
    return box.restore((j: BoxJob) => {
      const last = j.hostJobs.at(-1)
      if (j.tool === 'batch' || !last) return '主机重启时这批任务中断了：已经出的图在保存目录里，没出的重新调用'
      return async (ctl) => {
        const env: CallEnv = {
          owner: j.owner,
          cwd: j.cwd,
          outDir: j.outDir,
          signal: ctl.signal,
          clientName: j.client || undefined,
          adoptHostJob: last,
          onHostJob: ctl.hostJob,
          onProgress: (text, job) => ctl.progress(job.overall, text),
        }
        if (j.tool === 'edit') return { ...(await service.edit(j.args as never, env)) }
        const { images: _i, ...r } = await service.generate(j.args as never, env)
        return { ...r }
      }
    })
  }

  async function listen() {
    await host.listen()
    if (host.listening) {
      const n = restoreJobs()
      if (n) o.log('接过上一个主机没做完的任务', { count: n })
    }
    return host.listening
  }

  function close() {
    clearInterval(flush)
    endpoint.close()
    host.close()
  }

  return {
    host,
    convs,
    clients,
    box,
    service,
    endpoint,
    deps,
    maxParallel,
    outDirFor,
    agentStatus,
    listen,
    close,
    handing: () => handing,
  }
}

export type Runtime = ReturnType<typeof createRuntime>

/** 探一下端口上是谁：我们的主机回 { name, role }，没人听或不是我们的返回 undefined */
export function probeHost(port: number, timeoutMs = 1500): Promise<{ role?: string; pid?: number } | undefined> {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path: '/', timeout: timeoutMs }, (res) => {
      let body = ''
      res.on('data', (d) => (body += d))
      res.on('end', () => {
        try {
          const j = JSON.parse(body)
          resolve(j?.name === 'agent-panel-gpt-image' ? j : undefined)
        } catch {
          resolve(undefined)
        }
      })
    })
    req.on('timeout', () => req.destroy())
    req.on('error', () => resolve(undefined))
  })
}

/** 请占着端口的独立主机交接（面板后开时）；对方接了返回 true */
export function requestHandover(port: number, token: string): Promise<boolean> {
  return new Promise((resolve) => {
    const req = http.request(
      { host: '127.0.0.1', port, path: '/handover', method: 'POST', headers: { [TOKEN_HEADER]: token }, timeout: 3000 },
      (res) => {
        res.resume()
        resolve(res.statusCode === 202)
      },
    )
    req.on('timeout', () => req.destroy())
    req.on('error', () => resolve(false))
    req.end()
  })
}
