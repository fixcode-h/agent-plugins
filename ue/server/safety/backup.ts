import { constants, existsSync } from 'node:fs'
import { chmod, copyFile, mkdir, readdir, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { BridgeError, liveCards, rpc } from '../instances.ts'
import { p4AddFiles, p4EditFiles, p4SavePlan } from '../p4-checkout.ts'
import type { UeProject } from '../types.ts'
import { c, readJson, t } from '../util.ts'
import { packageOf } from './targets.ts'

/**
 * 保存、删除、改名会写盘，写完编辑器的撤销就帮不上了；没有版本管理、或文件还没提交过的，以前一存就回不去（体检 P08）。
 * 所以写盘前把将被覆盖的文件原样拷到 <项目>/Saved/UELink/Backup/<时间>/，ue_undo 和操作记录里能「还原到保存前」。
 * 备份是本机缓存（Saved 不进版本管理），按设置的天数和总大小清旧的，设成 0 天就不备份
 */
export interface BackupFile {
  package: string
  /** 磁盘上的绝对路径 */
  file: string
  /** 备份目录里的文件名；保存前磁盘上没有这个文件时不写 */
  copy?: string
  /** 写完以后的大小和修改时间：还原前核对，之后又被改过就不盖（别人同步、又存过一次） */
  size?: number
  mtimeMs?: number
}
interface Manifest {
  at: string
  why: 'save' | 'delete' | 'restore'
  files: BackupFile[]
}

const rootOf = (project: string) => path.join(project, 'Saved', 'UELink', 'Backup')
const limits = () => {
  const cfg = c().config()
  const days = Number(cfg.backupDays ?? 7)
  const mb = Number(cfg.backupMaxMB ?? 2048)
  return { days: Number.isFinite(days) ? days : 7, bytes: (Number.isFinite(mb) && mb > 0 ? mb : 2048) * 1024 * 1024 }
}

const info = (f: string) => stat(f).catch(() => undefined)

/** 写盘前备份；关掉了、一个文件都没有时回 undefined。备份失败不挡保存，把原因带回去写进结果 */
export async function backupBefore(
  p: UeProject,
  why: Manifest['why'],
  files: { package: string; file: string }[],
): Promise<{ dir?: string; error?: string; tooBig?: string[] }> {
  const { days, bytes } = limits()
  if (days <= 0 || !files.length) return {}
  const root = rootOf(p.root)
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..*/, '')
  const dir = path.join(root, `${stamp}-${Math.random().toString(36).slice(2, 6)}`)
  try {
    await mkdir(dir, { recursive: true })
    const list: BackupFile[] = []
    const tooBig: string[] = []
    let used = 0
    for (const [i, f] of files.entries()) {
      const s = await info(f.file)
      if (!s) {
        list.push({ package: f.package, file: f.file })
        continue
      }
      // 一次就超过总上限的（几个 GB 的关卡）不拷，免得把磁盘占满；写进结果让人知道这几个没有备份
      if (used + s.size > bytes) {
        tooBig.push(f.package)
        continue
      }
      used += s.size
      const copy = `${i}-${path.basename(f.file)}`
      await copyFile(f.file, path.join(dir, copy), constants.COPYFILE_FICLONE)
      list.push({ package: f.package, file: f.file, copy })
    }
    if (!list.length) {
      await rm(dir, { recursive: true, force: true })
      return tooBig.length ? { tooBig } : {}
    }
    await write(dir, { at: new Date().toISOString(), why, files: list })
    void prune(root, days, bytes).catch(() => undefined)
    return { dir, ...(tooBig.length && { tooBig }) }
  } catch (e) {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined)
    return { error: (e as Error).message }
  }
}

const write = (dir: string, m: Manifest) =>
  writeFile(path.join(dir, 'manifest.json'), JSON.stringify(m, null, 2), 'utf8')

/** 写盘做完：只留真的写了的那几个，记下写完的样子。返回有没有能还原的旧版本（一个都没写、写的全是新文件时没有，备份删掉） */
export async function sealBackup(dir: string, written: (f: BackupFile) => boolean): Promise<boolean> {
  const m = await readJson<Manifest | null>(path.join(dir, 'manifest.json'), null)
  if (!m) return false
  const files = m.files.filter(written)
  if (!files.some((f) => f.copy)) {
    await rm(dir, { recursive: true, force: true })
    return false
  }
  for (const f of files) {
    const s = await info(f.file)
    if (s) Object.assign(f, { size: s.size, mtimeMs: s.mtimeMs })
  }
  await write(dir, { ...m, files })
  return true
}

/** 旧的清掉：先按天数，再从最旧的开始删到总大小以内；最新的一份总是留着 */
async function prune(root: string, days: number, bytes: number) {
  const names = (await readdir(root).catch(() => [] as string[])).sort().reverse()
  let total = 0
  for (const [i, n] of names.entries()) {
    const dir = path.join(root, n)
    const s = await info(dir)
    if (!s?.isDirectory()) continue
    for (const f of await readdir(dir)) total += (await info(path.join(dir, f)))?.size ?? 0
    if (i > 0 && (total > bytes || Date.now() - s.mtimeMs > days * 86400000))
      await rm(dir, { recursive: true, force: true })
  }
}

/** 还原到写盘前：盖回备份的文件，编辑器里开着的重新从磁盘加载 */
export async function restoreBackup(p: UeProject, dir: string): Promise<Record<string, unknown>> {
  // 记录里的目录只认这个项目自己的备份目录下面的，别的路径一律不碰
  if (path.dirname(path.resolve(dir)) !== path.resolve(rootOf(p.root)))
    throw new BridgeError(t('这份备份不在项目的 Saved/UELink/Backup 里，没有还原'))
  const m = await readJson<Manifest | null>(path.join(dir, 'manifest.json'), null)
  if (!m) throw new BridgeError(t('备份已经清掉了（超过保留天数或总大小），用版本管理还原'))
  const back = m.files.filter((f) => f.copy)
  if (!back.length) throw new BridgeError(t('保存前磁盘上没有这些文件（新资源），没有可还原的版本：不要了就删掉它'))
  const changed: string[] = []
  for (const f of back) {
    const s = await info(f.file)
    const same = s ? s.size === f.size && s.mtimeMs === f.mtimeMs : f.size === undefined
    if (!same) changed.push(f.package)
  }
  if (changed.length)
    throw new BridgeError(
      t('这些文件在那次写盘之后又变过，没有还原（免得盖掉后来的改动）：{list}。先撤回后面那次，或用版本管理还原', {
        list: changed.slice(0, 10).join('、'),
      }),
    )
  const packages = back.map((f) => packageOf(f.package))
  const cards = (await liveCards(p.root)).filter((x) => x.kind === 'editor' || x.kind === 'background')
  for (const card of cards) {
    const d = (await rpc(card, 'asset.dirty', { all: true })) as { items?: { package: string }[] }
    const dirty = (d.items ?? []).map((i) => i.package).filter((x) => packages.includes(x))
    if (dirty.length)
      throw new BridgeError(
        t('编辑器里这些资源又有没保存的改动，还原会丢掉它们：{list}。先保存或放弃改动再还原', {
          list: dirty.slice(0, 10).join('、'),
        }),
      )
  }
  // 还原本身也写盘：现在的样子先留一份，还原错了能再换回来
  const now = await backupBefore(
    p,
    'restore',
    back.map((f) => ({ package: f.package, file: f.file })),
  )
  const files = back.map((f) => f.file)
  if (p.vcs === 'p4') {
    // 又提交过、变回只读的先签出；已经在变更列表里的留在原处
    const plan = await p4SavePlan(p.root, files.filter(existsSync))
    const bad = plan.error || (await p4EditFiles(p.root, plan.edit))
    if (bad) throw new BridgeError(t('P4 签出失败：{msg}', { msg: bad }))
  }
  for (const f of back) {
    await mkdir(path.dirname(f.file), { recursive: true })
    await copyFile(path.join(dir, f.copy!), f.file)
    // 备份的是签出前的只读文件时，拷出来也是只读的，编辑器接着存不进去
    await chmod(f.file, 0o644).catch(() => undefined)
  }
  // 删除时标记过删除的：文件回来了，改记成要提交的改动
  let p4Note = ''
  if (p.vcs === 'p4') {
    const plan = await p4SavePlan(p.root, files)
    p4Note = plan.error || (await p4EditFiles(p.root, plan.edit)) || (await p4AddFiles(p.root, plan.add))
  }
  for (const card of cards)
    await rpc(card, 'asset.revert', { packages, force: true }, 120000).catch((e: Error) => {
      throw new BridgeError(
        t('磁盘上已经还原，但编辑器重新加载失败：{msg}。重启编辑器前不要再保存这几个资源', { msg: e.message }),
      )
    })
  const redo = now.dir && (await sealBackup(now.dir, () => true)) ? now.dir : undefined
  const fresh = m.files.filter((f) => !f.copy).map((f) => f.package)
  return {
    restored: packages,
    why: m.why,
    ...(redo && { redo }),
    ...(p4Note && { vcs: { ok: false, error: p4Note } }),
    ...(cards.length && { reloaded: true }),
    ...(fresh.length && { note: t('这些是那次新建的，没有旧版本，留着没动：{list}', { list: fresh.join('、') }) }),
  }
}
