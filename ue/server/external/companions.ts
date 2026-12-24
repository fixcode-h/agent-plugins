import { readdir } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { Companion, CompanionCtx, CompanionServer } from '../../../sdk/server.ts'
import { alive, exists, readJsonLoose, t } from '../util.ts'

/**
 * 和 UE 插件一起用、自己带 MCP 服务的工具（面板插件接口 25 的 companions）：查 C++ 的 UEToVS、查 Lua 的 EmmyLua，
 * 和同时接着容易绕过签出的 Epic Unreal MCP。只看文件和配置里有没有，不起进程、不探测端口。
 * 写进 Agent 配置由面板做，这里只说写什么：和它们自己的安装器写的一字不差，两边谁先写都不会变成两份。
 * 自己会写项目配置的 Agent（projectFiles 不空，例如 .mcp.json 能提交给全组用）交给它们的安装器，这里只看不写
 */
interface Link {
  cli: string
  name: string
  server: CompanionServer
  /** 从哪个项目的配置里来的；空的是全局配置 */
  project?: string
}

/** 每个 Agent 接着的 MCP 服务，全局的和各项目里的。某一份读不出来当没有，别的照看 */
async function linksOf(x: CompanionCtx): Promise<Link[]> {
  const none = (): Record<string, CompanionServer> => ({})
  const from = async (cli: string, get: Promise<Record<string, CompanionServer>>, project?: string): Promise<Link[]> =>
    Object.entries(await get.catch(none)).map(([name, server]) => ({ cli, name, server, ...(project && { project }) }))
  const jobs = x.clis.flatMap((cli) => [
    from(cli.id, x.entries(cli.id)),
    ...(cli.projectFiles.length ? x.projects.map((p) => from(cli.id, x.projectEntries(cli.id, p.root), p.id)) : []),
  ])
  return (await Promise.all(jobs)).flat()
}

const onOf = (x: CompanionCtx, mine: Link[]) =>
  Object.fromEntries(x.clis.map((cli) => [cli.id, mine.some((l) => l.cli === cli.id)]))

/** 替哪几个 Agent 写：只有全局配置可写的 */
const globalOnly = (x: CompanionCtx) => x.clis.filter((cli) => !cli.projectFiles.length).map((cli) => cli.id)

/** 由它自己的安装器往项目里写的那几个 Agent，还有哪些项目没接上 */
function missingNote(x: CompanionCtx, mine: Link[], how: (files: string) => string): string {
  const own = x.clis.filter((cli) => cli.projectFiles.length)
  const left = x.projects.filter((p) =>
    own.some((cli) => !mine.some((l) => l.cli === cli.id && (!l.project || l.project === p.id))),
  )
  if (!left.length) return ''
  const files = [...new Set(own.flatMap((cli) => cli.projectFiles))].join('、')
  return `${how(files)}${t('还没接上的项目：{names}', { names: left.map((p) => p.name).join('、') })}`
}

const notes = (...list: string[]) => {
  const note = list.filter(Boolean).join('\n')
  return note ? { note } : {}
}

/** UEToVS 每次打开 UE 解决方案都会重写这个启动脚本；扩展自己的目录每次升级都换，配置里只能写它 */
const uetovsLauncher = () =>
  path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'UEToVS', 'Mcp', 'uetovs-mcp.cmd')

function uetovs(x: CompanionCtx, links: Link[]): Companion {
  const launcher = uetovsLauncher()
  const installed = exists(launcher)
  // 项目配置里是 cmd /c <脚本>，旧版直接写程序；名字被人改过的也认得出来
  const mine = links.filter(
    ({ name, server }) =>
      name === 'uetovs' || /uetovs-mcp\.cmd|UEToVS\.Mcp\.exe/i.test([server.command, ...(server.args ?? [])].join(' ')),
  )
  return {
    id: 'uetovs',
    name: 'UEToVS',
    desc: t('在 VS 建好的索引里查 C++ 符号、引用和文件，用 VS 调试器查问题'),
    installed,
    url: 'https://github.com/fixcode-h/UEToVS/releases',
    ...notes(
      installed ? '' : t('没找到 UEToVS：装好这个 VS 扩展后，用 VS 打开一次 UE 解决方案'),
      installed
        ? missingNote(x, mine, (files) =>
            t('{files} 由 UEToVS 写：在 VS 的「UEToVS 设置 → Agent / API」里点「写入 .mcp.json」。', { files }),
          )
        : '',
    ),
    // 没装也给：卸掉以后留在配置里的那一条，面板上要还能撤（没装时面板本来就不让接上）
    entry: {
      name: 'uetovs',
      command: launcher,
      args: [],
      // 面板对话里起的 Agent 带着它：UEToVS 靠它认出来，停调试前不再重复问
      fields: { env_vars: ['AGENT_PANEL_RUN'] },
      clis: globalOnly(x),
    },
    on: onOf(x, mine),
  }
}

const EMMYLUA_PORT = 9330
const isPort = (v: unknown): v is number => Number.isInteger(v) && Number(v) > 0 && Number(v) < 65536

/** 本机某个端口上的 /mcp */
function localMcp(url: string | undefined, port: number): boolean {
  if (!url) return false
  try {
    const u = new URL(url)
    return (
      ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname) &&
      u.port === String(port) &&
      /^\/mcp\/?$/.test(u.pathname)
    )
  } catch {
    return false
  }
}

/** 正开着的 IDE 有没有：每个进程登记一份 <pid>.json，IDE 崩了会留下 */
async function emmyluaOpen(dir: string): Promise<boolean> {
  const names = await readdir(path.join(dir, 'mcp-instances')).catch(() => [] as string[])
  return names.some((n) => /^\d+\.json$/.test(n) && alive(Number.parseInt(n, 10)))
}

async function emmylua(x: CompanionCtx, links: Link[]): Promise<Companion> {
  const dir = path.join(os.homedir(), '.emmylua')
  // 装过的记号，IDE 退出后也在；里面的端口是设置里的那个，不是这次临时落到的
  const plugin = await readJsonLoose<{ port?: unknown } | null>(path.join(dir, 'mcp-plugin.json'), null)
  const open = await emmyluaOpen(dir)
  const installed = !!plugin || open
  const port = isPort(plugin?.port) ? plugin.port : EMMYLUA_PORT
  const mine = links.filter(({ name, server }) => name === 'emmylua' || localMcp(server.url, port))
  return {
    id: 'emmylua',
    name: 'EmmyLua',
    desc: t('查 Lua 的声明、引用和报错，在 IDEA 里断点调试 Lua'),
    installed,
    url: 'https://github.com/fixcode-h/IntelliJ-EmmyLua/releases',
    ...notes(
      installed ? '' : t('没找到 EmmyLua：在 IDEA 里装上插件，或把旧版升级到最新，再打开一次项目'),
      installed && !open ? t('IDEA 没开着：打开项目以后 Agent 才用得了') : '',
      installed
        ? missingNote(x, mine, (files) =>
            t('{files} 由 EmmyLua 写：在 IDEA 的「工具 → EmmyLua 调试 → 安装 MCP 到项目」里装。', { files }),
          )
        : '',
    ),
    entry: { name: 'emmylua', url: `http://127.0.0.1:${port}/mcp`, clis: globalOnly(x) },
    on: onOf(x, mine),
  }
}

/** Epic 官方的那个默认监听的端口 */
const EPIC_PORT = 8000

/** 没接着的不列：不推荐装，只在接着时提醒 */
function epic(x: CompanionCtx, links: Link[]): Companion[] {
  const mine = links.filter(({ name, server }) => name === 'unreal-mcp' || localMcp(server.url, EPIC_PORT))
  if (!mine.length) return []
  return [
    {
      id: 'unreal-mcp',
      name: 'Unreal MCP',
      desc: t('Epic 官方的 UE 编辑器工具'),
      installed: true,
      on: onOf(x, mine),
      warn: t(
        'Epic 的 Unreal MCP 也接着：它改资源不签出 P4、不能撤回，和面板的 UE 工具同时用容易绕过签出。建议只留一个。',
      ),
    },
  ]
}

export async function ueCompanions(x: CompanionCtx): Promise<Companion[]> {
  const links = await linksOf(x)
  return [uetovs(x, links), await emmylua(x, links), ...epic(x, links)]
}
