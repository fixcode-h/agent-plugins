import path from 'node:path'
import type { ActivateServer, McpCatalog } from '../../sdk/server.ts'
import { installedBrowsers } from './bridge.ts'
import { openBrowser } from './open.ts'
import { TASK_FILES_DIR } from './store.ts'
import { JOBS_EVENT, STATUS_EVENT, type GptImageStatus } from '../shared/gpt-image/types.ts'
import { ConvBook, convUrl } from './gpt-image/convs.ts'
import { bundledExtVersion, pairingToken, placeExtension } from './gpt-image/extension-files.ts'
import { BridgeHost } from './gpt-image/host.ts'
import { registerProvider } from './gpt-image/provider.ts'
import { gptImageApi } from './gpt-image/routes.ts'
import { createService } from './gpt-image/service.ts'
import { gptImageTools } from './gpt-image/tools.ts'

/**
 * GPT 生图插件的服务端入口（面板插件接口 9）。改自用户给的 ChatGPT Image Bridge：
 * 原版是一个单独的 stdio MCP 进程 + 浏览器拉起的本机服务；搬进面板后本机服务跑在面板进程里（gpt-image/host.ts），
 * 浏览器扩展连它，工具由面板挂进对话（用户 2026-12-02「装了插件后，MCP 走面板暴露给 Agent」），
 * 同时登记成面板的网页生图提供方，UI 设计插件出图也走这里。
 */
const activate: ActivateServer = (ctx) => {
  const cfg = () => ctx.config()
  const num = (k: string, def: number) => {
    const v = Number(cfg()[k])
    return Number.isFinite(v) ? v : def
  }
  const port = num('port', 17871)
  const token = pairingToken(ctx.dataDir)
  const extensionDir = placeExtension(ctx.dir, ctx.dataDir, { token, port })
  const bundled = bundledExtVersion(ctx.dir)
  let lastOpen = 0

  // 同时生成的对话数上限：本机服务排队和提供方的对话池共用
  const maxParallel = () => Math.min(Math.max(Math.round(num('maxParallel', 5)), 1), 8)
  const host = new BridgeHost({
    port,
    token,
    maxParallel,
    workerIdleMin: () => Math.max(0, num('workerIdleMin', 30)),
    bundledVersion: () => bundled,
    // 扩展没连上：浏览器多半没开，按设置打开 ChatGPT（两分钟内最多一次，免得一排任务开一排窗口）
    onNeedBrowser: () => {
      if (cfg().autoOpen === false || Date.now() - lastOpen < 120_000) return
      lastOpen = Date.now()
      openBrowser('https://chatgpt.com/')
    },
    onChange: (what) => {
      if (what === 'jobs') ctx.pages.push(JOBS_EVENT, host.jobs)
      else ctx.pages.push(STATUS_EVENT, status())
    },
    log: (msg, data) => ctx.log.info(msg, data),
  })
  void host.listen()
  const convs = new ConvBook(ctx.dataDir)
  const service = createService({
    host,
    convs,
    bundledVersion: () => bundled,
    transparentMode: () => (cfg().transparentMode === 'green' ? 'green' : 'native'),
    config: cfg,
  })
  const unregister = registerProvider({ host, t: ctx.t, maxParallel, config: cfg })

  /** 默认存哪：插件参数「保存目录」（相对路径按对话的工作目录算），空时是对话目录下的 images/ */
  const outDirFor = (taskId: string, cwd: string) => {
    const o = String(cfg().outDir ?? '').trim()
    if (o) return path.isAbsolute(o) ? o : path.resolve(cwd || process.cwd(), o)
    return path.join(TASK_FILES_DIR, taskId, 'images')
  }

  function status(): GptImageStatus {
    return {
      listening: host.listening,
      port,
      ...(host.listenError ? { error: host.listenError } : {}),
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

  /** 给 Agent 的状态：在插件状态之外问扩展要页签（登录没有、忙不忙），加上这个对话开过的 ChatGPT 对话 */
  async function agentStatus(owner: string) {
    const s = status()
    const mine = convs.list(owner)
    const out: Record<string, unknown> = {
      ok: s.listening && s.connected,
      connected: s.connected,
      ...(s.error ? { error: s.error } : {}),
      extVersion: s.extVersion,
      bundledVersion: s.bundledVersion,
      maxParallel: s.maxParallel,
      running: s.running,
      queued: s.jobs.filter((j) => j.state === 'queued').length,
      ...(s.quota
        ? { quota: { minutesLeft: Math.ceil((s.quota.until - Date.now()) / 60_000), text: s.quota.text.slice(0, 200) } }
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
    if (!s.listening)
      notes.push('插件的本机服务没起来：请用户在 设置 → 插件 → GPT 生图 里看原因（多半是端口被占，换一个端口）')
    else if (!s.connected)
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
      if (s.extVersion && s.bundledVersion && s.extVersion !== s.bundledVersion)
        notes.push(`扩展 v${s.extVersion} 不是插件带的 v${s.bundledVersion}：手上的任务跑完后会自己重新加载`)
    }
    if (notes.length) out.notes = notes
    return out
  }

  const app = gptImageApi({
    host,
    status,
    extensionDir: () => extensionDir,
    skillsRoot: () => path.join(ctx.dir, 'skills'),
    outDir: () => String(cfg().outDir ?? ''),
    t: ctx.t,
  })
  const summary = '用浏览器里已登录的 ChatGPT 网页生图、改图，图片存到本地'
  const hint =
    '要画图、出素材时用 gptimage_generate（先按技能 gpt-image 把需求拆成需求单），改已有的图用 gptimage_edit；图片默认存在对话目录的 images/ 下，返回后打开看图检查。'
  const catalogTools = () => gptImageTools({ service, status: agentStatus, outDir: outDirFor }, { taskId: '', cwd: '' })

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
                tools: () =>
                  gptImageTools(
                    { service, status: agentStatus, outDir: outDirFor },
                    { taskId: run.taskId, cwd: run.cwd ?? '' },
                  ),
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
      host.sendConfig()
    },
    stop: () => {
      unregister()
      host.close()
    },
  }
}

export default activate
