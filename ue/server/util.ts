import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { McpResult, PluginServerContext } from '../../sdk/server.ts'

/** 插件上下文（activate 时设一次）：各模块用 c() 取数据目录、参数、文案 */
let current: PluginServerContext | undefined
export function setCtx(ctx: PluginServerContext) {
  current = ctx
}
export function c(): PluginServerContext {
  if (!current) throw new Error('UE 插件还没有激活')
  return current
}
/** 没激活时（bp-check/cli.ts 这类独立脚本）按中文原文填：报错的路上取不到 t，会反过来报「还没有激活」把原因盖住 */
export const t = (zh: string, vars?: Record<string, string | number>) =>
  current ? current.t(zh, vars) : zh.replace(/\{(\w+)\}/g, (m, k: string) => String(vars?.[k] ?? m))

export const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json; charset=utf-8' } })

/** JSON 文件在，但读不出来（合并冲突、手改坏了、没权限）：message 原样给页面和 Agent 看，说清是哪个文件、要先修好 */
export class JsonFileError extends Error {
  readonly file: string
  constructor(file: string, message: string) {
    super(message)
    this.name = 'JsonFileError'
    this.file = file
  }
}
export const badJson = (file: string) =>
  new JsonFileError(file, t('{file} 不是合法 JSON（可能有合并冲突），先修好再用', { file }))
/** 版本号不认识：多半是同事用更新的插件存的。当成空的读，下一次保存就把里面的东西全盖掉了 */
export const badVersion = (file: string, version: unknown) =>
  new JsonFileError(
    file,
    version === undefined
      ? t('{file} 里没有版本号，不是 UE 插件存的格式，先修好再用', { file })
      : t('{file} 的版本是 {version}，现在装的 UE 插件不认识：先升级 UE 插件再用', {
          file,
          version: String(version),
        }),
  )

/** 按契约解析读到的内容；字段对不上（合并时漏删一行、手改错了）时 zod 只说哪个字段，这里带上文件名，才知道去修哪个 */
export function shaped<T>(file: string, parse: () => T): T {
  try {
    return parse()
  } catch (e) {
    const issues = (e as { issues?: { path: PropertyKey[]; message: string }[] }).issues
    if (!issues) throw e
    const why = issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('；')
    throw new JsonFileError(file, t('{file} 的格式不对：{why}', { file, why }))
  }
}

/**
 * 读 JSON：只有文件不存在才用默认值；解析不了、没权限读都抛错（JsonFileError）。
 * 用户要保留的东西（gm.json、收藏、片段、函数库、设置……）都走这个：以前读不出来当成空的，有合并冲突标记的文件
 * 会在下一次保存时被整份盖掉。写之前先读一遍的，读失败就不写。只给本机缓存、运行状态用的走 readJsonLoose
 */
export async function readJson<T>(file: string, fallback: T): Promise<T> {
  let text: string
  try {
    text = await readFile(file, 'utf8')
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code
    if (code === 'ENOENT' || code === 'ENOTDIR') return fallback
    throw new JsonFileError(file, t('读不了 {file}：{why}', { file, why: (e as Error).message }))
  }
  try {
    return JSON.parse(text.replace(/^\uFEFF/, '')) as T
  } catch {
    throw badJson(file)
  }
}

/** 已经记过日志的坏文件：名片、探测文件几秒读一次，一个坏文件只记一条，读通了再坏才再记 */
const warned = new Set<string>()

/**
 * 宽松版：读不出来就用默认值，不报错。只给丢了也能重新得到、或只在本机存运行状态的东西用——缓存、最近记录、
 * 别的程序写的名片（正在写一半时读到半截是常事）。不是「文件不存在」的记一笔日志，免得坏了没人知道
 */
export async function readJsonLoose<T>(file: string, fallback: T): Promise<T> {
  try {
    const v = await readJson(file, fallback)
    warned.delete(file)
    return v
  } catch (e) {
    if (!warned.has(file)) {
      warned.add(file)
      current?.log?.warn('UE：文件读不出来，按没有处理', { file, error: (e as Error).message })
    }
    return fallback
  }
}

/**
 * 先写临时文件再改名：写到一半进程退出也不会留下半个文件。只给本机用的（插件数据目录、Saved）写；
 * 项目文档根里团队共用的文件走 doc-files/write.ts（P4 要先签出）
 */
export async function writeText(file: string, text: string) {
  await mkdir(path.dirname(file), { recursive: true })
  // 带随机后缀：两处同时写同一个文件时不会用上同一个临时文件
  const tmp = `${file}.${process.pid}.${uid()}.tmp`
  await writeFile(tmp, text)
  await rename(tmp, file).catch(async (e) => {
    await rm(tmp, { force: true })
    throw e
  })
}
export const writeJson = (file: string, data: unknown) => writeText(file, JSON.stringify(data, null, 2) + '\n')

/**
 * 按 key 排队：同一个 key 的一件做完再做下一件，不同 key 互不等。前一件失败不影响后一件。
 * 给「读—改—写」用：两次几乎同时来时各读各的，后写的会把先写的盖掉
 */
export function keyedQueue() {
  const last = new Map<string, Promise<unknown>>()
  return <T>(key: string, fn: () => Promise<T>): Promise<T> => {
    const run = (last.get(key) ?? Promise.resolve()).then(fn, fn)
    const tail: Promise<unknown> = run
      .catch(() => undefined)
      // 后面没人排了就把这一格去掉，表里不攒用过的 key
      .then(() => (last.get(key) === tail ? last.delete(key) : undefined))
    last.set(key, tail)
    return run
  }
}

/** 跑一个命令拿输出：不经过 shell，超时按失败算 */
export function run(
  cmd: string,
  args: string[],
  opts: { cwd?: string; timeout?: number } = {},
): Promise<{ code: number; out: string; err: string }> {
  return new Promise((resolve) => {
    execFile(
      cmd,
      args,
      { cwd: opts.cwd, timeout: opts.timeout ?? 15000, windowsHide: true, maxBuffer: 8 * 1024 * 1024 },
      (e, out, err) => {
        const code = e ? (typeof (e as { code?: unknown }).code === 'number' ? (e as { code: number }).code : -1) : 0
        resolve({ code, out: String(out ?? ''), err: String(err ?? (e ? e.message : '')) })
      },
    )
  })
}

/** 进程还在不在（Windows 上 kill(pid, 0) 同样可用） */
export function alive(pid: number) {
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    // 没权限发信号说明进程在（别的用户的进程）
    return (e as NodeJS.ErrnoException).code === 'EPERM'
  }
}

export const exists = (p: string) => !!p && existsSync(p)
export const now = () => new Date().toISOString()
export const uid = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`

/** 只有一段文字的 MCP 结果 */
export const mcpText = (text: string, isError = false): McpResult => ({
  content: [{ type: 'text', text }],
  ...(isError ? { isError: true } : {}),
})

/** 给 Agent 的结果限长：超长的截断并说明怎么取全量 */
export function clip(s: string, max = 12000) {
  if (s.length <= max) return s
  return `${s.slice(0, max)}\n…（还有 ${s.length - max} 个字符没列出：缩小范围、按属性路径单独取，或用 file=true 写成文件只回路径（ue_get、ue_asset export 支持））`
}
