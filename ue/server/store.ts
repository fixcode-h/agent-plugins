import { existsSync } from 'node:fs'
import path from 'node:path'
import { GmStore as GmSchema, isOldGm, parseGm, type GmStore } from '../shared/gm/schema.ts'
import { docsRoot, legacyDocsRoot } from './doc-root.ts'
import { readObjLib, writeObjLib } from './obj-lib/store.ts'
import type { UeProject } from './types.ts'
import { editingDoc, writeDocJson } from './doc-files/write.ts'
import { badVersion, c, keyedQueue, readJson, readJsonLoose, shaped, writeJson } from './util.ts'

/**
 * GM 的东西（gm.json v2：宏、表格关联、对象列表、自定义 GM、模块、常用，契约见 shared/gm/schema.ts）：
 * 默认存在项目文档根的 AgentPanel/UE/gm.json（用户 2026-11-21：GM 相关的都默认放 docs 下，和 Lua GM 扫描设置同一个目录，
 * 可以提交、团队共用）；项目设置选「只在本机」时存插件数据目录。控制台历史、监视列表、GM 最近执行只存本机（下面的 LocalState）。
 * gm.json 改了（网页、Agent 的 ue_gm save / remove、别人提交后拉下来）都推 gm 事件给网页（gm-custom/watch.ts），不轮询
 */
export const GM_EVENT = 'gm'
/** Agent 在服务端记了一条调用记录（ue_gm action=call）：开着的 GM 页重读本机状态 */
export const GM_RECENT_EVENT = 'gm-recent'

type P = Pick<UeProject, 'id' | 'root' | 'gmStore'>

/** 每个项目最近一次算出的 gm.json 位置：工具的 targets 是同步的、拿不到项目，按它报（没算过就报不出，给空） */
const seenGmFile = new Map<string, string>() // 模块状态：只是缓存，重启后第一次读写 gm.json 时补上
export const gmFile = (p: P) => {
  const f =
    p.gmStore === 'local'
      ? path.join(c().dataDir, 'gm', `${encodeURIComponent(p.id)}.json`)
      : path.join(docsRoot(p), 'AgentPanel', 'UE', 'gm.json')
  seenGmFile.set(p.id, f)
  return f
}
export const knownGmFile = (projectId: string) => {
  const f = seenGmFile.get(projectId)
  return f ? [f] : []
}

/** 以前放过 gm.json 的地方：项目的 .agent-panel/ue、升级前按旧规则猜的文档根 */
const oldGmFiles = (p: P) => [
  path.join(p.root, '.agent-panel', 'ue', 'gm.json'),
  path.join(legacyDocsRoot(p.root), 'AgentPanel', 'UE', 'gm.json'),
]

/**
 * 新位置还没有 gm.json、旧位置有：第一次读时搬过来（用户 2026-11-21）。只带宏和表格关联——
 * 旧的收藏 favGm / favConsole 照规格第 1 节不再读；旧文件留着不删（可能已经提交进版本管理，删不删由用户定）
 */
async function adoptOldGm(p: P, file: string) {
  if (p.gmStore === 'local' || existsSync(file)) return
  const old = oldGmFiles(p).find((f) => path.resolve(f) !== path.resolve(file) && existsSync(f))
  if (!old) return
  // 旧文件坏了要报出来：当成没有的话，下一次保存就在新位置存了一份空的，以前的宏再也搬不过来
  const next = await readGmFile(old)
  await writeDocJson(file, next).then(
    () => c().log?.info('UE：gm.json 搬到项目文档根', { project: p.id, from: old, to: file }),
    (e: Error) => c().log?.warn('UE：旧 gm.json 没搬过来', { error: e.message }),
  )
}

const gmOf = (raw: unknown, file: string): GmStore => {
  const g = shaped(file, () => parseGm(raw))
  if (!g) throw badVersion(file, (raw as { version?: unknown }).version)
  return g
}
const readGmFile = async (file: string) => gmOf(await readJson<unknown>(file, null), file)

/**
 * 读 GM 的东西（文件坏了、版本不认识就抛错，说清是哪个文件，页面和工具原样显示）：gm.json + 对象库 objects.json（0.53.0 起对象列表单独存，GM 页和测试页共用，obj-lib/store.ts）。
 * 合成一份交出去，GM 页和 ue_gm 照旧按 GmStore 用
 */
export async function readGm(p: P): Promise<GmStore> {
  const file = gmFile(p)
  await adoptOldGm(p, file)
  const raw = await readJson<unknown>(file, null)
  const gm = gmOf(raw, file)
  // 没有版本号的旧格式一次性升级成 v2 写回（只在本机的那种没有「搬家」那一步）；空文件没东西可升，不动它
  if (isOldGm(raw) && Object.keys(raw).length) {
    await writeDocJson(file, gm).then(
      () => c().log?.info('UE：旧格式的 gm.json 已升级', { project: p.id, file }),
      // 存不进去（只读又签出不了）：这次照样能看，下次读到再升
      (e: Error) => c().log?.warn('UE：旧格式的 gm.json 没升级成', { file, error: e.message }),
    )
  }
  const lib = await readObjLib(p, file, raw)
  return { ...gm, objects: lib.objects, objFolders: lib.objFolders }
}

/**
 * 写之前按契约校验（网页整份传上来的、Agent 拼的都过一遍）：对象列表写进 objects.json，其余写 gm.json；
 * 写完推 gm 事件让打开着的 GM 页、测试页刷新。
 * 先把两份现有的都读通再写任何一份：读不通（合并冲突、更新的插件存的）就拒绝，不拿页面上的旧内容盖掉团队的文件，
 * 也不留下写了一半（一份新一份旧）的状态。两次保存挨得近时排队，先来的先写完，不会反过来把新的盖成旧的
 */
export const writeGm = (p: P, data: unknown) => editingDoc(gmFile(p), () => writeGmNow(p, data))

async function writeGmNow(p: P, data: unknown) {
  const next = GmSchema.parse(data)
  await readGm(p)
  const { objects, objFolders, ...rest } = next
  await writeObjLib(p, gmFile(p), { objects, objFolders })
  await writeDocJson(gmFile(p), rest)
  c().pages?.push(GM_EVENT, { project: p.id })
  return next
}

export interface LocalState {
  /** 控制台历史（新的在后），最多 200 条 */
  console: string[]
  /** 监视：对象路径 + 属性路径 */
  watch: { path: string; prop: string; label?: string; target?: string }[]
  /** Object 页最近搜过的（「类::名字开头」，UObject 时只有名字开头）和固定的对象 */
  recent: string[]
  pinned: { path: string; label: string }[]
  /** 资源页文件夹树里收藏的文件夹（包路径 /Game/Data） */
  folders: string[]
  /** GM 页最近执行的（新的在前，最多 60 条）：只存本机，点一行把参数填回去 */
  gmRecent: GmRun[]
}
export interface GmRun {
  /** GM 页里的条目 key（lua:名字 / cpp:类.名字 / custom:id） */
  key: string
  name: string
  /** 按顺序的参数；自定义 GM 是 {参数名: 值} */
  args: string[] | Record<string, unknown>
  /** 实际执行的：Lua 代码或控制台写法 */
  code: string
  ok: boolean
  /** 输出的头一行或报错 */
  out: string
  at: string
  /**
   * 对象调用的一次（GM 页「调用记录」，2026-11-22）：key 是 `objcall:<对象名>`，这里记能填回工作台的东西。
   * mode：call 调函数 / get 读取 / set 改值；fn 是函数名或属性路径
   */
  call?: { obj: string; mode: 'call' | 'get' | 'set'; fn?: string; props?: string[]; many?: string }
}
const LOCAL: LocalState = { console: [], watch: [], recent: [], pinned: [], folders: [], gmRecent: [] }
const localFile = (id: string) => path.join(c().dataDir, 'local', `${encodeURIComponent(id)}.json`)

export async function readLocal(id: string): Promise<LocalState> {
  return { ...LOCAL, ...(await readJsonLoose<Partial<LocalState>>(localFile(id), {})) }
}
/**
 * 同一个项目的本机状态一次只改一处：两次执行几乎同时回来时（宏、右键连点），各自「读—改—写」会互相盖掉（B3）。
 * 按项目排队，前一个写完再读下一个
 */
const serial = keyedQueue()

export const patchLocal = (id: string, patch: Partial<LocalState>) => serial(id, () => patchLocalNow(id, patch))

/** 最近执行追加一条（新的在前，最多 60 条）：网页只发这一条，不整份写回 */
export const pushGmRecent = (id: string, run: GmRun) =>
  serial(id, async () => {
    const s = await readLocal(id)
    return patchLocalNow(id, { gmRecent: [run, ...(s.gmRecent ?? [])].slice(0, 60) })
  })

async function patchLocalNow(id: string, patch: Partial<LocalState>) {
  const next = { ...(await readLocal(id)), ...patch }
  next.console = next.console.slice(-200)
  next.recent = next.recent.slice(0, 12)
  next.folders = (next.folders ?? []).slice(0, 50)
  await writeJson(localFile(id), next) // doc-write-ok: 本机状态在插件数据目录
  return next
}
export const pushConsoleHistory = (id: string, cmd: string) =>
  serial(id, async () => {
    const s = await readLocal(id)
    await patchLocalNow(id, { console: [...s.console.filter((x) => x !== cmd), cmd] })
  })
