/**
 * 面板外的 Agent 用 GPT 生图的入口（打成单文件 host/gpt-image-mcp.mjs，放在插件数据目录里，见 gpt-image/host-files.ts）。
 * 接入方 CLI 的 MCP 配置是 `node <数据目录>/host/gpt-image-mcp.mjs`，env 里带接入凭据 GPT_IMAGE_KEY。
 *
 * 两种跑法：
 * - 默认（stdio）：CLI 拉起它，它把 CLI 的 JSON-RPC 转给本机端口上的主机（/mcp，带凭据和工作目录）。
 *   端口上没人（面板没开）就拉起一个独立主机再转；主机换了（面板接管、独立主机重启）就重新握手，CLI 感觉不到。
 *   怎么转、什么时候能重发在面板共用的转接程序里（面板 server/plugins/mcp-endpoint/stdio.ts，ADR 0114），这里只管主机在哪、怎么拉起来。
 * - `--host`：独立主机。和面板里的插件跑同一套部件（gpt-image/runtime.ts），扩展连它；
 *   面板后开时把端口交给面板；没有任务、没人调用 10 分钟后自己退出。
 *
 * 面板自己起的 CLI 也可能读到这个条目（CLI 的全局配置）：环境里有 AGENT_PANEL_RUN 时不给工具，面板对话里的生图由面板直接提供。
 */
import { spawn } from 'node:child_process'
import { appendFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { openBrowser } from '../open.ts'
import { runStdioBridge, type RpcReply } from '../plugins/mcp-endpoint/stdio.ts'
import { mcpText, type RpcMessage } from '../plugins/mcp-endpoint/rpc.ts'
import { PANEL_RUN_ENV } from '../../shared/mcp-library/plugin-entry.ts'
import { HOST_CONFIG, readHostConfig, type HostConfig } from '../gpt-image/host-files.ts'
import { CLIENT_HEADER, CWD_HEADER, createRuntime, probeHost } from '../gpt-image/runtime.ts'
import { TOOL_STATUS } from '../../shared/gpt-image/types.ts'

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
    const busy = rt.box.busy() || rt.host.running || rt.endpoint.running()
    if (busy) lastActive = Date.now()
    else if (Date.now() - lastActive > IDLE_EXIT_MS && !rt.handing()) {
      log('空闲 10 分钟，退出')
      rt.close()
      process.exit(0)
    }
  }, 30_000)
}

// ---------- stdio 转接 ----------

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
  let failed = ''
  // 起不来时 Node 不抛异常，只发 error：没人接的话整个转接程序会退出
  child.on('error', (e) => (failed = e.message))
  child.unref()
  for (let i = 0; i < 40 && !failed; i++) {
    await sleep(250)
    if (await probeHost(port)) return
  }
  if (failed) throw new Error(`独立生图主机拉不起来：${failed}`)
  throw new Error(`拉起独立生图主机后 10 秒还没在 127.0.0.1:${port} 上起来，看 ${path.join(HERE, 'host.log')}`)
}

/** 面板起的 CLI 读到了这个条目：不给工具，面板对话里的生图由面板直接提供 */
function answerInPanel(msg: RpcMessage, version: string): RpcReply {
  if (msg.method === 'initialize')
    return {
      result: {
        protocolVersion: msg.params?.protocolVersion ?? '2025-03-26',
        capabilities: { tools: {} },
        serverInfo: { name: 'gptimage', version: version || '1' },
        instructions: '在 Agent 面板里，GPT 生图由面板直接提供（gpt-image 服务），这里不重复给工具。',
      },
    }
  if (msg.method === 'tools/list') return { result: { tools: [] } }
  if (/\/list$/.test(String(msg.method))) return { result: {} }
  return { error: { code: -32601, message: '在 Agent 面板里请用面板的 gpt-image 工具' } }
}

const isStatus = (msg: RpcMessage) => msg.params?.name === TOOL_STATUS

async function runStdio() {
  const conf = loadConfig()
  const inPanel = !!process.env[PANEL_RUN_ENV]
  const host = {
    url: `http://127.0.0.1:${conf.port}/mcp`,
    headers: { [CLIENT_HEADER]: KEY, [CWD_HEADER]: encodeURIComponent(process.cwd()) },
  }
  let starting: Promise<void> | undefined
  const bridge = runStdioBridge({
    target: async ({ leaving }) => {
      // 只是告诉主机会话结束：它不在了就算了，别为这个再拉起一个
      if (leaving) return (await probeHost(conf.port)) ? host : { down: '生图主机已经退出' }
      try {
        // 几条消息同时到、端口上都没人时只拉起一个
        await (starting ??= ensureHost(conf.port).finally(() => (starting = undefined)))
        return host
      } catch (e) {
        return { down: (e as Error).message }
      }
    },
    answer: async (msg) => (inPanel ? answerInPanel(msg, conf.bundledVersion) : undefined),
    whenDown: (_msg, why) => ({ error: { code: -32000, message: why } }),
    // 等结果的时候主机换了（面板关了、更新了）：任务在新主机上续接，重新握手接着等，Agent 感觉不到
    harmless: (msg) => msg.method !== 'tools/call' || (isStatus(msg) && msg.params.arguments?.action !== 'cancel'),
    whenLost: (msg) => {
      const why = '和生图主机的连接断了'
      if (msg.method !== 'tools/call') return { error: { code: -32000, message: `${why}，再试一次` } }
      if (isStatus(msg)) return { result: mcpText(`${why}：再调一次就行，在跑的任务不受影响`, true) }
      // 生图、改图不能替它重来：扩展可能已经在画了，再发一遍就多耗一次额度
      const next = `先 ${TOOL_STATUS} action=jobs 看有没有它，有就 action=wait job=<任务号> 接着等，没有再重新调`
      return { result: mcpText(`${why}，这张有没有开始画不确定：${next}`, true) }
    },
  })
  await bridge.done
  process.exit(0)
}

if (process.argv.includes('--host')) void runHost()
else void runStdio()
