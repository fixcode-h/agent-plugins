import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { UeProject } from '../types.ts'
import { t, uid } from '../util.ts'
import { luaBuildConfig } from './config.ts'
import { toolLauncher } from './launch.ts'
import { moduleFile, parseSources } from './module-names.ts'

export { moduleFile, parseSources } from './module-names.ts'

/**
 * 「重载取脚本」的项目工具（用户 2026-12-05：reload 的脚本由自定义工具获取，交给现有的 reload 加载；有些项目要先编 luac 再加载 luac）。
 * 设置里挂了工具后，ue_lua action=reload 和编完自动重载先跑它拿到每个模块要加载的文件，再交给 UELink 的 lua.reload sources 加载
 * （拷回旧表、换掉 Lua 堆里的旧函数引用只在 UELink 一处做）。
 * 模块经工具参数交过去：modules（空格隔开的模块名）、files（空格隔开的文件，相对脚本目录）、filelist（每行一个文件的列表文件），
 * 工具有哪个填哪个；工具在输出里逐行写 `模块名=文件路径`（.lua 或 .luac，相对项目根或绝对路径），别的行当日志
 */

/** 一次重载最多等多久：重载应该很快，卡住的当失败，进程连子进程一起结束 */
const TIMEOUT_MS = 60000
/** 回给 Agent / 编译页的输出最多多少字（ADR 0067） */
const MAX_OUTPUT = 2000

export interface ToolReloadResult {
  ok: boolean
  tool: string
  modules: string[]
  /** 工具输出里认出的「模块 → 文件」 */
  sources: Record<string, string>
  code: number
  output: string
  error?: string
}

/** 设置里挂的重载工具 id；没挂为空 */
export const reloadToolId = (p: UeProject) => luaBuildConfig(p).reloadTool

/** 跑取脚本工具：返回认出的文件；一个都没认出或退出码不对算失败 */
export async function fetchReloadSources(
  p: UeProject,
  modules: string[],
  norm: (m: string) => string,
): Promise<ToolReloadResult> {
  const toolId = reloadToolId(p)
  const launcher = await toolLauncher()
  const brief = (await launcher.list(p.id)).tools.find((x) => x.id === toolId)
  if (!brief)
    throw new Error(
      t(
        'Lua 编译设置里「重载取脚本」挂的工具 {id} 在项目里找不到了（可能被删了或改了 id）：到 Lua 页「编译工具」里重新选',
        {
          id: toolId,
        },
      ),
    )
  const has = (n: string) => brief.params.some((x) => x.name === n)
  const files = modules.map(moduleFile)
  const args: Record<string, unknown> = {}
  if (has('modules')) args.modules = modules.join(' ')
  if (has('files')) args.files = files.join(' ')
  if (has('filelist')) {
    const dir = path.join(p.root, 'Saved', 'AgentPanel', 'lua-build')
    await mkdir(dir, { recursive: true })
    const listFile = path.join(dir, `reload-${uid()}.files.txt`)
    await writeFile(listFile, files.join('\n') + '\n')
    args.filelist = listFile
  }
  const started = await launcher.spawn(p.id, toolId, args, { source: 'ue', title: t('Lua 重载取脚本') })
  const okExit = started.tool.okExit.length ? started.tool.okExit : [0]
  const t0 = Date.now()
  let text = ''
  const feed = (d: Buffer) => {
    text += d.toString('utf8')
    // 只留尾巴：重载工具一般只打几行，刷屏的也只看最后的结论
    if (text.length > MAX_OUTPUT * 4) text = text.slice(-MAX_OUTPUT * 2)
  }
  started.child.stdout?.on('data', feed)
  started.child.stderr?.on('data', feed)
  const code = await new Promise<number>((resolve) => {
    let done = false
    const finish = (c: number) => {
      if (done) return
      done = true
      clearTimeout(timer)
      resolve(c)
    }
    const timer = setTimeout(() => {
      finish(-2)
      if (started.child.pid)
        void import('@panel/server/exec/tracked').then(
          (m) => m.stopTree(started.child.pid!, { waitMs: 5000 }),
          () => started.child.kill(),
        )
    }, TIMEOUT_MS)
    started.child.on('error', () => finish(-1))
    started.child.on('close', (c) => finish(c ?? -1))
  })
  const sources = parseSources(text, modules, norm)
  const exitOk = okExit.includes(code)
  const missing = modules.filter((m) => !sources[m])
  const ok = exitOk && !missing.length
  launcher.noteRun(p.id, toolId, { ok, ms: Date.now() - t0 })
  const output = text.replace(/\r/g, '').trim().slice(-MAX_OUTPUT)
  return {
    ok,
    tool: toolId,
    modules,
    sources,
    code,
    output,
    ...(code === -2
      ? { error: t('重载取脚本工具 {s} 秒没结束，已经停掉', { s: TIMEOUT_MS / 1000 }) }
      : !exitOk
        ? { error: t('重载取脚本工具退出码 {code}', { code }) }
        : missing.length
          ? {
              error: t('工具输出里没有这些模块的「模块名=文件路径」：{list}', { list: missing.join(', ') }),
            }
          : {}),
  }
}
