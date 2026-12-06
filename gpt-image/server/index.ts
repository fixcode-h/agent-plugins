import path from 'node:path'
import type { ActivateServer, McpCatalog } from '../../sdk/server.ts'
import { installedBrowsers } from './bridge.ts'
import { openBrowser } from './open.ts'
import { TASK_FILES_DIR } from './store.ts'
import { JOBS_EVENT, STATUS_EVENT, type GptImageStatus } from '../shared/gpt-image/types.ts'
import { bundledExtVersion, pairingToken, placeExtension } from './gpt-image/extension-files.ts'
import { placeHostFiles, writeHostConfig } from './gpt-image/host-files.ts'
import { registerProvider } from './gpt-image/provider.ts'
import { gptImageApi } from './gpt-image/routes.ts'
import { registerGptImageExternal } from './gpt-image/external.ts'
import { createRuntime, numOf, probeHost, requestHandover } from './gpt-image/runtime.ts'
import { gptImageTools } from './gpt-image/tools.ts'

/**
 * GPT 生图插件的服务端入口（面板插件接口 9）。改自用户给的 ChatGPT Image Bridge：
 * 原版是一个单独的 stdio MCP 进程 + 浏览器拉起的本机服务；搬进面板后本机服务跑在面板进程里（gpt-image/host.ts），
 * 浏览器扩展连它，工具由面板挂进对话（用户 2026-12-02「装了插件后，MCP 走面板暴露给 Agent」），
 * 同时登记成面板的网页生图提供方，UI 设计插件出图也走这里。
 * 2026-12-06 起面板外的 Agent 也能接入（同一端口的 /mcp，按接入凭据认人，见 gpt-image/runtime.ts）；
 * 面板没开时由独立主机（standalone/main.ts）顶上，面板后开时请它交接端口。
 */
const activate: ActivateServer = (ctx) => {
  const cfg = () => ctx.config()
  const port = numOf(cfg(), 'port', 17871)
  const token = pairingToken(ctx.dataDir)
  const extensionDir = placeExtension(ctx.dir, ctx.dataDir, { token, port })
  const bundled = bundledExtVersion(ctx.dir)
  // 面板没开时给外部 Agent 用的独立主机：脚本和配置放到数据目录，接入方的 MCP 配置指向它（standalone/main.ts）
  const hostConf = () => ({ port, token, dataDir: ctx.dataDir, bundledVersion: bundled, settings: { ...cfg() } })
  const hostScript = placeHostFiles(ctx.dir, ctx.dataDir, hostConf())
  let stopped = false

  const rt = createRuntime({
    role: 'panel',
    dataDir: ctx.dataDir,
    port,
    token,
    config: cfg,
    bundledVersion: () => bundled,
    panelOutDir: (taskId) => path.join(TASK_FILES_DIR, taskId, 'images'),
    openBrowser,
    log: (msg, data) => ctx.log.info(msg, data),
    onChange: (what) => {
      if (what === 'jobs') ctx.pages.push(JOBS_EVENT, host.jobs)
      else ctx.pages.push(STATUS_EVENT, status())
    },
  })
  const { host, maxParallel } = rt
  const unregisterExternal = registerGptImageExternal(rt, () => hostScript)

  /**
   * 占端口：面板没开时外部 Agent 拉起过独立主机、它还占着端口，就请它交接——它不再接新任务，手上的做完就退出，
   * 这边每两秒试一次；等的这段时间面板对话的生图先排着（host.portWait），不报「本机服务没起来」
   */
  async function start() {
    if (await rt.listen()) return
    const who = await probeHost(port)
    if (who?.role !== 'standalone') return
    let release!: () => void
    host.portWait = new Promise<void>((r) => (release = r))
    let asked = 0
    while (!stopped && !host.listening) {
      if (Date.now() - asked > 30_000) {
        asked = Date.now()
        await requestHandover(port, token)
        host.listenError = ctx.t('面板外的独立生图主机占着端口，正在等它做完手上的任务后交给面板')
        ctx.pages.push(STATUS_EVENT, status())
      }
      await new Promise((r) => setTimeout(r, 2000))
      if (!stopped && !(await probeHost(port))) await rt.listen()
    }
    host.portWait = undefined
    release()
    ctx.pages.push(STATUS_EVENT, status())
  }
  void start()
  const unregister = registerProvider({ host, t: ctx.t, maxParallel, config: cfg })

  function status(): GptImageStatus {
    return {
      listening: host.listening,
      port,
      ...(host.listenError && !host.listening ? { error: host.listenError } : {}),
      connected: !!host.extension,
      extVersion: host.extension ? host.extInfo.version : undefined,
      bundledVersion: bundled,
      extensionDir,
      browsers: installedBrowsers(),
      tabs: [],
      maxParallel: maxParallel(),
      running: host.running,
      jobs: host.jobs,
      quota: host.quota && host.quota.until > Date.now() ? host.quota : undefined,
      outDir: String(cfg().outDir ?? ''),
    }
  }

  const app = gptImageApi({
    host,
    status,
    rt,
    hostScript: () => hostScript,
    extensionDir: () => extensionDir,
    skillsRoot: () => path.join(ctx.dir, 'skills'),
    outDir: () => String(cfg().outDir ?? ''),
    t: ctx.t,
  })
  const summary = '用浏览器里已登录的 ChatGPT 网页生图、改图，图片存到本地'
  const hint =
    '要画图、出素材时用 gptimage_generate（先按技能 gpt-image 把需求拆成需求单），改已有的图用 gptimage_edit；图片默认存在对话目录的 images/ 下，返回后打开看图检查。'
  const catalogTools = () => gptImageTools(rt.deps, { taskId: '', cwd: '' })

  return {
    fetch: (req) => app.fetch(req),
    // 所有 Agent 对话都给（包括工作流节点、派出的子任务：画素材常常是交给子任务做的）；演练时不挂，免得白占额度
    tools: (run) =>
      run.dryRun
        ? { skip: ctx.t('演练不生图') }
        : {
            servers: [
              {
                name: 'gpt-image',
                summary,
                tools: () => gptImageTools(rt.deps, { taskId: run.taskId, cwd: run.cwd ?? '' }),
              },
            ],
            hint,
          },
    catalog: (): McpCatalog => ({
      servers: [
        { name: 'gpt-image', summary, attach: ctx.t('所有 Agent 对话（演练时不挂）'), hint, tools: catalogTools },
      ],
    }),
    status: async () => {
      const s = status()
      return {
        [ctx.t('本机服务')]: s.listening ? `127.0.0.1:${s.port}` : s.error || ctx.t('没起来'),
        [ctx.t('浏览器扩展')]: s.connected ? `v${s.extVersion}` : ctx.t('没连上'),
        [ctx.t('正在生成')]: s.running,
      }
    },
    // 端口改了要重开本机服务（扩展目录里的 pairing.json 也跟着重写）；其他参数（并发、空闲关闭）马上发给扩展
    onConfig: (next, prev) => {
      if (Number(next.port) !== Number(prev.port)) return true
      writeHostConfig(ctx.dataDir, hostConf())
      host.sendConfig()
    },
    stop: () => {
      unregisterExternal()
      stopped = true
      unregister()
      rt.close()
    },
  }
}

export default activate
