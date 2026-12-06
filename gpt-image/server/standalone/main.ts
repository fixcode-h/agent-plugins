/**
 * 面板外的 Agent 用 GPT 生图的入口（打成单文件 host/gpt-image-mcp.mjs，放在插件数据目录里，见 gpt-image/host-files.ts）。
 * 接入方 CLI 的 MCP 配置是 `node <数据目录>/host/gpt-image-mcp.mjs`，env 里带接入凭据 GPT_IMAGE_KEY。
 *
 * 两种跑法：
 * - 默认（stdio）：CLI 拉起它，它把 CLI 的 JSON-RPC 转给本机端口上的主机（/mcp，带凭据和工作目录）。
 *   端口上没人（面板没开）就拉起一个独立主机再转；主机换了（面板接管、独立主机重启）就重新握手，CLI 感觉不到。
 * - `--host`：独立主机。和面板里的插件跑同一套部件（gpt-image/runtime.ts），扩展连它；
 *   面板后开时把端口交给面板；没有任务、没人调用 10 分钟后自己退出。
 *
 * 面板自己起的 CLI 也可能读到这个条目（CLI 的全局配置）：环境里有 AGENT_PANEL_RUN 时不给工具，面板对话里的生图由面板直接提供。
 */
import { spawn } from 'node:child_process'
import { appendFileSync, statSync } from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { openBrowser } from '../open.ts'
import { PANEL_RUN_ENV } from '../../shared/mcp-library/plugin-entry.ts'
import { HOST_CONFIG, readHostConfig, type HostConfig } from '../gpt-image/host-files.ts'
import { CLIENT_HEADER, CWD_HEADER, createRuntime, probeHost } from '../gpt-image/runtime.ts'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const CONFIG_FILE = path.join(HERE, HOST_CONFIG)
const KEY = process.env.GPT_IMAGE_KEY ?? ''
const IDLE_EXIT_MS = 10 * 60_000

function loadConfig(): HostConfig {
  const c = readHostConfig(CONFIG_FILE)
  if (!c) {
    process.stderr.write(`读不到 ${CONFIG_FILE}：先在 Agent 面板里启用一次 GPT 生图插件\n`)
    process.exit(1)
  }
  return c
}

// ---------- 独立主机 ----------

async function runHost() {
  let conf = loadConfig()
  let mtime = 0
  let checked = 0
  // 面板改了插件参数会重写配置文件：隔几秒看一眼
  const settings = () => {
    if (Date.now() - checked > 3000) {
      checked = Date.now()
      try {
        const m = statSync(CONFIG_FILE).mtimeMs
        if (m !== mtime) {
          mtime = m
          conf = readHostConfig(CONFIG_FILE) ?? conf
        }
      } catch {
        // 文件没了照旧用内存里的
      }
    }
    return conf.settings
  }
  const logFile = path.join(HERE, 'host.log')
  const log = (msg: string, data?: Record<string, unknown>) => {
    try {
      appendFileSync(logFile, `${new Date().toISOString()} ${msg}${data ? ' ' + JSON.stringify(data) : ''}\n`)
    } catch {
      // 记不下日志不影响生图
    }
  }
  let lastActive = Date.now()
  const rt = createRuntime({
    role: 'standalone',
    dataDir: conf.dataDir,
    port: conf.port,
    token: conf.token,
    config: settings,
    bundledVersion: () => conf.bundledVersion,
    openBrowser,
    log,
    onChange: () => (lastActive = Date.now()),
    onHandedOver: () => {
      log('已把端口交给面板，退出')
      process.exit(0)
    },
  })
  if (!(await rt.listen())) {
    // 端口已经有人（面板或另一个独立主机）：不用我了
    log('端口已被占用，不启动', { port: conf.port, error: rt.host.listenError })
    process.exit(0)
  }
  log('独立主机已启动', { port: conf.port, pid: process.pid })
  setInterval(() => {
    const busy = rt.box.running().length || rt.host.running || rt.endpoint.running()
    if (busy) lastActive = Date.now()
    else if (Date.now() - lastActive > IDLE_EXIT_MS && !rt.handing()) {
      log('空闲 10 分钟，退出')
      rt.close()
      process.exit(0)
    }
  }, 30_000)
}

// ---------- stdio 转接 ----------

interface Reply {
  status: number
  headers: http.IncomingHttpHeaders
  /** JSON 回包，或事件流里的每条消息 */
  messages: unknown[]
}

function post(port: number, body: unknown, sid: string): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const data = Buffer.from(JSON.stringify(body))
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        path: '/mcp',
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          'content-length': data.length,
          [CLIENT_HEADER]: KEY,
          [CWD_HEADER]: encodeURIComponent(process.cwd()),
          ...(sid ? { 'mcp-session-id': sid } : {}),
        },
      },
      (res) => {
        const messages: unknown[] = []
        const sse = /text\/event-stream/.test(String(res.headers['content-type'] ?? ''))
        let buf = ''
        res.setEncoding('utf8')
        res.on('data', (d: string) => {
          buf += d
          if (!sse) return
          // 事件流：一条一条转给 CLI（进度通知马上到，不等最后的结果）
          let i: number
          while ((i = buf.indexOf('\n\n')) >= 0) {
            const ev = buf.slice(0, i)
            buf = buf.slice(i + 2)
            const line = ev.split('\n').find((l) => l.startsWith('data: '))
            if (line) write(JSON.parse(line.slice(6)))
          }
        })
        res.on('end', () => {
          if (!sse && buf.trim()) {
            try {
              messages.push(JSON.parse(buf))
            } catch {
              // 不是 JSON（例如 403 空体）
            }
          }
          resolve({ status: res.statusCode ?? 0, headers: res.headers, messages })
        })
      },
    )
    req.on('error', reject)
    req.end(data)
  })
}

const write = (m: unknown) => {
  if (Array.isArray(m)) m.forEach(write)
  else process.stdout.write(JSON.stringify(m) + '\n')
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** 端口上没人：拉起独立主机（自己退出不影响它），等它起来 */
async function ensureHost(port: number) {
  if (await probeHost(port)) return
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), '--host'], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
    env: { ...process.env, [PANEL_RUN_ENV]: '' },
  })
  child.unref()
  for (let i = 0; i < 40; i++) {
    await sleep(250)
    if (await probeHost(port)) return
  }
  throw new Error(`拉起独立生图主机后 10 秒还没在 127.0.0.1:${port} 上起来，看 ${path.join(HERE, 'host.log')}`)
}

async function runStdio() {
  const conf = loadConfig()
  const inPanel = !!process.env[PANEL_RUN_ENV]
  let sid = ''
  let initMsg: any
  /** 握手被拒（凭据不对）的原因：之后的请求都回这句，不再去问主机 */
  let initError = ''
  let ready: Promise<void> = Promise.resolve()

  /** 转一条；主机换了（404）就用原来的 initialize 重新握手再转，主机在交接（503）就等等再转，没人听就拉起独立主机 */
  async function forward(msg: any, attempt = 0): Promise<void> {
    let r: Reply
    try {
      r = await post(conf.port, msg, msg.method === 'initialize' ? '' : sid)
    } catch {
      if (attempt > 3) throw new Error(`连不上 127.0.0.1:${conf.port} 上的生图主机`)
      await ensureHost(conf.port)
      return forward(msg, attempt + 1)
    }
    if (msg.method === 'initialize') {
      if (r.status === 200) sid = String(r.headers['mcp-session-id'] ?? '')
      else initError = String((r.messages[0] as any)?.error?.message ?? `生图主机拒绝了连接（HTTP ${r.status}）`)
    } else if (!sid && initError) throw new Error(initError)
    if (r.status === 404 && initMsg && attempt < 3) {
      // 重新握手被拒（凭据刚被撤销）时直接回拒绝的原因，不回「会话已过期」让人摸不着头脑
      const why = await reinit()
      if (why) {
        if (msg.id !== undefined && msg.id !== null)
          write({ jsonrpc: '2.0', id: msg.id, error: { code: -32001, message: why } })
        return
      }
      return forward(msg, attempt + 1)
    }
    if (r.status === 503 && attempt < 200) {
      await sleep(Number(r.headers['retry-after'] ?? 3) * 1000)
      return forward(msg, attempt + 1)
    }
    // 通知没有回包；主机对通知回的错误也不转（CLI 不认 id 为空的回包）
    if (msg.id === undefined || msg.id === null) return
    for (const m of r.messages) write(m)
  }

  /** 重新握手；被拒时返回原因 */
  async function reinit() {
    const r = await post(conf.port, initMsg, '')
    if (r.status === 200) {
      sid = String(r.headers['mcp-session-id'] ?? '')
      await post(conf.port, { jsonrpc: '2.0', method: 'notifications/initialized' }, sid)
      return ''
    }
    if (r.status === 404 || r.status === 503) return ''
    sid = ''
    initError = String((r.messages[0] as any)?.error?.message ?? `生图主机拒绝了连接（HTTP ${r.status}）`)
    return initError
  }

  /** 面板起的 CLI 读到了这个条目：不给工具，面板对话里的生图由面板直接提供 */
  function answerInPanel(msg: any) {
    if (msg.id === undefined || msg.id === null) return
    const reply = (result: unknown) => write({ jsonrpc: '2.0', id: msg.id, result })
    if (msg.method === 'initialize')
      reply({
        protocolVersion: msg.params?.protocolVersion ?? '2025-03-26',
        capabilities: { tools: {} },
        serverInfo: { name: 'gptimage', version: conf.bundledVersion || '1' },
        instructions: '在 Agent 面板里，GPT 生图由面板直接提供（gpt-image 服务），这里不重复给工具。',
      })
    else if (msg.method === 'tools/list') reply({ tools: [] })
    else if (msg.method === 'ping' || /\/list$/.test(String(msg.method))) reply({})
    else
      write({
        jsonrpc: '2.0',
        id: msg.id,
        error: { code: -32601, message: '在 Agent 面板里请用面板的 gpt-image 工具' },
      })
  }

  const rl = createInterface({ input: process.stdin })
  rl.on('line', (line) => {
    if (!line.trim()) return
    let msg: any
    try {
      msg = JSON.parse(line)
    } catch {
      return
    }
    if (inPanel) return answerInPanel(msg)
    const fail = (e: unknown) => {
      if (msg.id !== undefined && msg.id !== null)
        write({ jsonrpc: '2.0', id: msg.id, error: { code: -32000, message: (e as Error).message } })
    }
    // 握手先做完，其余的并发转（生图要等很久，别挡住别的请求）
    if (msg.method === 'initialize') {
      initMsg = msg
      ready = forward(msg).catch(fail)
      return
    }
    void ready.then(() => forward(msg)).catch(fail)
  })
  rl.on('close', () => {
    if (!sid) process.exit(0)
    // 告诉主机这个会话结束了；主机没了也无所谓
    const req = http.request({
      host: '127.0.0.1',
      port: conf.port,
      path: '/mcp',
      method: 'DELETE',
      headers: { 'mcp-session-id': sid },
    })
    req.on('error', () => process.exit(0))
    req.on('close', () => process.exit(0))
    req.end()
    setTimeout(() => process.exit(0), 1000).unref()
  })
}

if (process.argv.includes('--host')) void runHost()
else void runStdio()
