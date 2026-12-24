import { createHash } from 'node:crypto'
import { constants, createReadStream } from 'node:fs'
import { copyFile, mkdir, readdir, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { UeProject } from '../types.ts'
import { c, readJson } from '../util.ts'

/**
 * 保存、删除、改名会写盘，写完编辑器的撤销就帮不上了；没有版本管理、或文件还没提交过的，以前一存就回不去（体检 P08）。
 * 所以写盘前把将被覆盖的文件原样拷到 <项目>/Saved/UELink/Backup/<时间>/，ue_undo 和操作记录里能「还原到保存前」。
 * 备份是本机缓存（Saved 不进版本管理），按设置的天数和总大小清旧的，设成 0 天就不备份。
 * 这里只管留备份、封口、清理；拿备份还原在 restore.ts
 */

/** 一个文件某一刻的样子 */
export interface Mark {
  size: number
  mtimeMs: number
  /** 内容的哈希：还原会换掉修改时间（Linux / Mac 上拷出来的是新时间），时间对不上时靠它认出内容没变 */
  sha1?: string
}

export interface BackupFile {
  package: string
  /** 磁盘上的绝对路径 */
  file: string
  /** 备份目录里的文件名；没有时：before 也没有是写盘前磁盘上没有这个文件，before 有是太大、或关掉了备份没拷 */
  copy?: string
  /** 写盘前的样子：UE 说失败、或没等到回复时，靠它认出到底写没写；原来没有这个文件时不写 */
  before?: Mark
  /** 写完以后的样子：还原前核对，之后又被改过就不盖（别人同步、又存过一次）；写完文件没了（删除）时不写 */
  after?: Mark
}

export interface Manifest {
  at: string
  why: 'save' | 'delete' | 'restore'
  files: BackupFile[]
  /** 没等到 UE 的回复：写没写不知道，还原时逐个和备份比内容 */
  unsure?: true
}

export const backupRoot = (project: string) => path.join(project, 'Saved', 'UELink', 'Backup')
const limits = () => {
  const cfg = c().config()
  const days = Number(cfg.backupDays ?? 7)
  const mb = Number(cfg.backupMaxMB ?? 2048)
  return { days: Number.isFinite(days) ? days : 7, bytes: (Number.isFinite(mb) && mb > 0 ? mb : 2048) * 1024 * 1024 }
}
/** 设置里开着备份 */
export const backupOn = () => limits().days > 0

const info = (f: string) => stat(f).catch(() => undefined)

/** 流式算：关卡、贴图有几百 MB，不整个读进内存 */
async function sha1Of(file: string): Promise<string | undefined> {
  const h = createHash('sha1')
  try {
    for await (const chunk of createReadStream(file)) h.update(chunk as Buffer)
    return h.digest('hex')
  } catch {
    return undefined
  }
}

/** 现在的样子；文件不在时回 undefined */
export async function markOf(file: string, hash = false): Promise<Mark | undefined> {
  const s = await info(file)
  if (!s) return undefined
  const sha1 = hash ? await sha1Of(file) : undefined
  return { size: s.size, mtimeMs: s.mtimeMs, ...(sha1 && { sha1 }) }
}

/** 文件还是记下时的样子吗（记的是「没有这个文件」时，现在也得没有） */
export async function sameAs(file: string, mark: Mark | undefined): Promise<boolean> {
  const s = await info(file)
  if (!s || !mark) return !s && !mark
  if (s.size !== mark.size) return false
  return s.mtimeMs === mark.mtimeMs || (!!mark.sha1 && (await sha1Of(file)) === mark.sha1)
}

/** 两个文件内容一样 */
export async function sameContent(a: string, b: string): Promise<boolean> {
  const [x, y] = await Promise.all([info(a), info(b)])
  if (!x || !y || x.size !== y.size) return false
  const h = await sha1Of(a)
  return !!h && h === (await sha1Of(b))
}

/**
 * 正在用的备份目录（还没封口的、正拿来还原的）：清理旧备份时跳过。以前还原前先给现状留底，留底时顺手清旧的，
 * 正拷到一半的那份被删掉，磁盘停在一半新一半旧
 */
const inUse = new Set<string>()

const release = (dir: string) => inUse.delete(path.resolve(dir))

/** 用着这份备份做一件事，期间不会被清掉 */
export async function holdBackup<T>(dir: string, fn: () => Promise<T>): Promise<T> {
  inUse.add(path.resolve(dir))
  try {
    return await fn()
  } finally {
    release(dir)
  }
}

/** 这份备份用不着了 */
export async function dropBackup(dir: string) {
  release(dir)
  await rm(dir, { recursive: true, force: true }).catch(() => undefined)
}

/**
 * 写盘前备份。备份失败不挡保存，把原因带回去写进结果。
 * 关掉了备份、太大没拷的也记下写盘前的样子：UE 说失败时要靠它认出哪些其实已经写了，封口时没有能还原的就整份删掉。
 * why 是 restore 时关掉备份也照拷：换到一半出错要靠它换回去，用完由 swap.ts 删
 */
export async function backupBefore(
  p: UeProject,
  why: Manifest['why'],
  files: { package: string; file: string }[],
): Promise<{ dir?: string; error?: string; tooBig?: string[] }> {
  if (!files.length) return {}
  const { days, bytes } = limits()
  const copying = days > 0 || why === 'restore'
  const root = backupRoot(p.root)
  // 带毫秒：清旧的按名字排新旧，一秒里留了两份（还原前留的底）时不能分不清哪份新
  const stamp = new Date().toISOString().replace(/[-:.Z]/g, '')
  const dir = path.join(root, `${stamp}-${Math.random().toString(36).slice(2, 6)}`)
  inUse.add(path.resolve(dir))
  try {
    await mkdir(dir, { recursive: true })
    const list: BackupFile[] = []
    const tooBig: string[] = []
    let used = 0
    for (const [i, f] of files.entries()) {
      const item: BackupFile = { package: f.package, file: f.file, before: await markOf(f.file) }
      list.push(item)
      if (!item.before || !copying) continue
      // 一次就超过总上限的（几个 GB 的关卡）不拷，免得把磁盘占满；写进结果让人知道这几个没有备份
      if (used + item.before.size > bytes) {
        tooBig.push(f.package)
        continue
      }
      used += item.before.size
      item.copy = `${i}-${path.basename(f.file)}`
      await copyFile(f.file, path.join(dir, item.copy), constants.COPYFILE_FICLONE)
    }
    await write(dir, { at: new Date().toISOString(), why, files: list })
    if (days > 0) void prune(root, days, bytes).catch(() => undefined)
    return { dir, ...(tooBig.length && { tooBig }) }
  } catch (e) {
    await dropBackup(dir)
    return copying ? { error: (e as Error).message } : {}
  }
}

const write = (dir: string, m: Manifest) =>
  writeFile(path.join(dir, 'manifest.json'), JSON.stringify(m, null, 2), 'utf8')

export const readBackup = (dir: string) => readJson<Manifest | null>(path.join(dir, 'manifest.json'), null)

/** 只留 files 这几个，记下它们现在的样子 */
async function seal(dir: string, m: Manifest, files: BackupFile[]) {
  await dropCopies(dir, m, files)
  const done: BackupFile[] = []
  for (const f of files) {
    const after = await markOf(f.file, true)
    done.push({ ...f, after })
  }
  await write(dir, { at: m.at, why: m.why, files: done })
}

/** 还没封口的备份里去掉几个：一张图的 Actor 文件没备份全，剩下的拿来还原也是张残缺的图 */
export async function trimBackup(dir: string, packages: Set<string>) {
  const m = await readBackup(dir)
  if (!m) return
  const files = m.files.filter((f) => !packages.has(f.package))
  await dropCopies(dir, m, files)
  await write(dir, { ...m, files })
}

/** 不留的那几个的拷贝删掉，不占备份的总大小 */
async function dropCopies(dir: string, m: Manifest, keep: BackupFile[]) {
  for (const f of m.files) if (f.copy && !keep.includes(f)) await rm(path.join(dir, f.copy), { force: true })
}

/** 写盘做完：只留真的写了的那几个，记下写完的样子。返回有没有能还原的旧版本（一个都没写、写的全是新文件时没有，备份删掉） */
export async function sealBackup(dir: string, written: (f: BackupFile) => boolean): Promise<boolean> {
  try {
    const m = await readBackup(dir)
    const files = m?.files.filter(written) ?? []
    if (!m || !files.some((f) => f.copy)) {
      await dropBackup(dir)
      return false
    }
    await seal(dir, m, files)
    return true
  } finally {
    release(dir)
  }
}

/**
 * 写盘的操作失败了，备份留不留。以前一失败就删掉备份，可是 UE 可能已经写了一部分（2.28 有一个存不进去就只回一句错），
 * 或者没等到回复、过一会儿照样写盘，改坏了的正好没有东西可还原。
 * told：UE 明确回了失败，按写盘前记的大小和时间比，变了的留下并封口（touched），一个没变就删掉整份返回 null；
 * 没有回复（超时、断线）时做没做不知道，整份留着，还原时再逐个比内容（restore.ts）；本来就没有能还原的（关掉了备份）回 null
 */
export async function settleFailedBackup(
  dir: string,
  told: boolean,
): Promise<{ touched: string[]; unsure: boolean } | null> {
  try {
    const m = await readBackup(dir)
    if (!m) return null
    if (!told) {
      if (!m.files.some((f) => f.copy)) {
        await dropBackup(dir)
        return null
      }
      await write(dir, { ...m, unsure: true })
      return { touched: [], unsure: true }
    }
    const touched: BackupFile[] = []
    for (const f of m.files) if (!(await sameAs(f.file, f.before))) touched.push(f)
    if (!touched.length) {
      await dropBackup(dir)
      return null
    }
    await seal(dir, m, touched)
    return { touched: touched.map((f) => f.file), unsure: false }
  } finally {
    release(dir)
  }
}

/** 旧的清掉：先按天数，再从最旧的开始删到总大小以内；最新的一份、正在用的总是留着 */
async function prune(root: string, days: number, bytes: number) {
  const names = (await readdir(root).catch(() => [] as string[])).sort().reverse()
  let total = 0
  for (const [i, n] of names.entries()) {
    const dir = path.join(root, n)
    const s = await info(dir)
    if (!s?.isDirectory()) continue
    for (const f of await readdir(dir)) total += (await info(path.join(dir, f)))?.size ?? 0
    if (i > 0 && !inUse.has(path.resolve(dir)) && (total > bytes || Date.now() - s.mtimeMs > days * 86400000))
      await rm(dir, { recursive: true, force: true })
  }
}
