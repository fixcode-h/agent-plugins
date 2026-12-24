import { existsSync } from 'node:fs'
import { chmod, copyFile, mkdir, rename, rm } from 'node:fs/promises'
import path from 'node:path'
import { retry } from '../install-files.ts'
import { BridgeError, info, liveCards, rpc, type Card } from '../instances.ts'
import { p4AddFiles, p4EditFiles, p4RevertUnchanged, p4SavePlan } from '../p4-checkout.ts'
import type { UeProject } from '../types.ts'
import { t, uid } from '../util.ts'
import { backupBefore, backupOn, dropBackup, readBackup, sameAs, sealBackup } from './backup.ts'
import { belongsTo, externalFiles, isExternalPackage, isMapFile } from './external.ts'
import { isOldBridge } from './old-bridge.ts'
import { release } from './owners.ts'
import { objectPathOf } from './targets.ts'

/**
 * 把磁盘上的一批资源换成另一份、编辑器开着就让它重新加载：撤回保存 / 删除（restore.ts）和「还原到这一版」
 * （asset-diff/restore.ts）共用。要么全部换好，要么磁盘和原来一样并说清原因，不停在一半——以前先盖磁盘再让编辑器
 * 重新加载，编辑器不肯（正在 PIE）时磁盘是旧的、内存里是新的，用户以为没还原，随手一存又把坏的写回去
 */
export interface SwapFile {
  package: string
  file: string
  /** 把要换上的内容写到 tmp */
  put: (tmp: string) => Promise<void>
}

export interface SwapResult {
  /** 换之前的样子留在哪，能再换回来 */
  redo?: string
  /** 没有 redo 的原因 */
  noRedo?: string
  reloaded: boolean
  /** 磁盘换好了，编辑器有没有重新加载不知道（没等到回复） */
  reloadError?: string
  /** P4 里没登记上的原因 */
  vcsError?: string
}

/** 换好之后要告诉人的，撤回和「还原到这一版」返回同样的字段，网页一处显示（web/restore-result.ts） */
export const swapReport = (r: SwapResult) => ({
  ...(r.reloaded && { reloaded: true }),
  ...(r.reloadError && { reloadError: r.reloadError }),
  ...(r.vcsError && { vcs: { ok: false, error: r.vcsError } }),
})

type Target = Pick<SwapFile, 'package' | 'file'>

const names = (list: string[]) => list.slice(0, 10).join('、') + (list.length > 10 ? ` … +${list.length - 10}` : '')
const isLevel = (f: Target) => isMapFile(f.file) || isExternalPackage(f.package)
/** UE 里的包名不分大小写 */
const inside = (list: string[]) => {
  const set = new Set(list.map((x) => x.toLowerCase()))
  return (f: Target) => set.has(f.package.toLowerCase())
}

const editorsOf = async (p: UeProject) =>
  (await liveCards(p.root)).filter((x) => x.kind === 'editor' || x.kind === 'background')

interface MapStatus {
  package?: string
  pie?: boolean
  dirty?: string[]
  dirtyCount?: number
}
const mapStatus = async (card: Card) => (await rpc(card, 'editor.map', { action: 'status' })) as MapStatus

/** 这些资源在这个编辑器里有没有没保存的改动（重新加载会把它们冲掉）；问不出来就抛错，不能当成没有 */
export async function unsavedIn(card: Card, files: Target[]): Promise<string[]> {
  const d = (await rpc(card, 'asset.dirty', { all: true })) as { items?: { package: string }[] }
  const hit = files.filter(inside((d.items ?? []).map((i) => i.package)))
  if (!isOldBridge(card)) return hit.map((f) => f.package)
  // 2.28 的 asset.dirty 不认 all，只列面板改过的：用户手动改的要逐个问，不然重新加载就冲掉了
  const rest = files.filter((f) => !hit.includes(f))
  const levels = rest.filter(isLevel)
  if (levels.length && card.kind === 'editor') {
    const st = await mapStatus(card)
    hit.push(...levels.filter(inside(st.dirty ?? [])))
    if ((st.dirtyCount ?? 0) > (st.dirty?.length ?? 0))
      throw new BridgeError(
        t('编辑器里没保存的关卡包有 {n} 个，认不全里面有没有这次要还原的，没有还原：先在编辑器里保存或放弃它们', {
          n: st.dirtyCount ?? 0,
        }),
      )
  }
  const assets = rest.filter((f) => !isLevel(f))
  // 编辑器在后台时一秒只处理几次请求，一批里的一起问
  for (let i = 0; i < assets.length; i += 20)
    await Promise.all(
      assets.slice(i, i + 20).map(async (f) => {
        const r = await rpc(card, 'asset.describe', { path: objectPathOf(f.package) }).catch((e: BridgeError) => {
          // 磁盘上没有（刚删掉的）、内存里也没有：没有要丢的改动
          if (!e.noReply && !existsSync(f.file)) return {} as Record<string, unknown>
          throw new BridgeError(
            t('问不出编辑器里 {pkg} 有没有没保存的改动，没有还原（关掉编辑器后能还原）：{msg}', {
              pkg: f.package,
              msg: e.message,
            }),
          )
        })
        if (r.dirty === true) hit.push(f)
      }),
    )
  return hit.map((f) => f.package)
}

/**
 * 动磁盘之前先查：编辑器会不肯重新加载的、里面没保存的改动会被冲掉的，有一样就抛错，一个文件都不动。
 * discard：用户确认过丢掉没保存的改动。返回要重新加载的编辑器
 */
export async function checkReload(p: UeProject, files: Target[], discard = false): Promise<Card[]> {
  const cards = await editorsOf(p)
  const levels = files.filter(isLevel)
  for (const card of cards) {
    const inst = await info(card)
    if (!inst.online)
      throw new BridgeError(
        t('没有还原，磁盘上的文件没动：编辑器（PID {pid}）没有回应，换了文件也没法让它重新加载。{msg}', {
          pid: card.pid,
          msg: inst.error ?? '',
        }),
      )
    const st = levels.length && card.kind === 'editor' ? await mapStatus(card) : undefined
    // 2.29 在 PIE 里不肯重新加载；2.28 不拦，会把正在跑的游戏用着的资源换掉
    if (st?.pie || inst.worlds.some((w) => w.type === 'PIE'))
      throw new BridgeError(
        t(
          '没有还原，磁盘上的文件没动：正在 PIE，编辑器这时不能重新加载资源。先停掉 PIE（ue_editor action=pie_stop）再来',
        ),
      )
    if (st?.package && (await openNow(st.package, levels)))
      throw new BridgeError(
        t(
          '没有还原，磁盘上的文件没动：{map} 正在编辑器里开着，它的 Actor 各自存成文件，不能单独重新加载。先在编辑器里打开别的图（ue_editor action=open_map），还原后再打开它',
          { map: st.package },
        ),
      )
    const dirty = discard ? [] : await unsavedIn(card, files)
    if (dirty.length)
      throw new BridgeError(
        t('编辑器里这些资源又有没保存的改动，还原会丢掉它们：{list}。先保存或放弃改动再还原', { list: names(dirty) }),
      )
  }
  return cards
}

/** 要换的里面有没有正开着的这张图、并且它的 Actor 各自存成文件（没开着的照常换，编辑器下次打开时读到的就是新的） */
async function openNow(map: string, levels: Target[]) {
  if (levels.some((f) => belongsTo(f.package, map))) return true
  const self = levels.find(inside([map]))
  return !!self && (await externalFiles(map, self.file)).length > 0
}

/** cards 是 checkReload 查过的那几个 */
export async function swapFiles(p: UeProject, cards: Card[], list: SwapFile[]): Promise<SwapResult> {
  const files = list.map((f) => f.file)
  const opened = await openFiles(p, files.filter(existsSync))
  // 换错了、换到一半出错都靠它换回去；关掉备份时也留，用完再删
  const now = await backupBefore(p, 'restore', list)
  /** 没做成：签出的退回去，留的底删掉。stuck 是没能换回去的，odd 是编辑器里可能已经是另一版的 */
  const giveUp = async (why: string, stuck: string[] = [], odd: string[] = []) => {
    if (p.vcs === 'p4') await p4RevertUnchanged(p.root, opened.filter(existsSync)).catch(() => undefined)
    if (!stuck.length && now.dir) await dropBackup(now.dir)
    const lines = [
      why,
      stuck.length
        ? t('这几个没能换回去：{list}。原来的内容留在 {dir}，关掉编辑器后手动拷回去', {
            list: names(stuck),
            dir: now.dir ?? '',
          })
        : t('磁盘上的文件和原来一样。'),
      odd.length
        ? t('这几个在编辑器里可能已经是另一版、和磁盘对不上，重启编辑器之前不要保存：{list}', { list: names(odd) })
        : '',
    ]
    return new BridgeError(lines.filter(Boolean).join('\n'))
  }
  if (!now.dir || now.tooBig?.length)
    throw await giveUp(
      t('没有还原：现在的样子没能先留一份底，换错了就换不回来（{why}）', {
        why:
          now.error ??
          t('{list} 超过了备份的总大小上限，在插件参数里调大再来', {
            list: names(now.tooBig ?? list.map((f) => f.package)),
          }),
      }),
    )
  const done: string[] = []
  try {
    await replaceAll(list, done)
  } catch (e) {
    const stuck = await putBack(now.dir, done)
    const { code, message: msg } = e as NodeJS.ErrnoException
    const why = ['EBUSY', 'EPERM', 'EACCES'].includes(code ?? '')
      ? t('没有还原：文件换不进去，多半是编辑器或别的程序正占着它，关掉编辑器再来（{msg}）', { msg })
      : t('没有还原：文件写不进去（{msg}）', { msg })
    throw await giveUp(why, stuck)
  }
  // 单个 Actor 的包编辑器一律不肯重新加载：只发别的；它们所在的图没开着（checkReload 查过），下次打开时读到的就是换好的
  const packages = list.map((f) => f.package).filter((x) => !isExternalPackage(x))
  const r = packages.length ? await reloadIn(cards, packages) : { loaded: [] }
  if (r.refused !== undefined) {
    const stuck = await putBack(now.dir, files)
    // 一批里已经按换上的那份重新加载了的，磁盘换回去之后再加载一次，不然内存和磁盘对不上
    const odd = await reloadBack(r.loaded, list)
    throw await giveUp(t('没有还原：编辑器不肯重新加载，{msg}', { msg: r.refused }), stuck, odd)
  }
  const redo = backupOn() && (await sealBackup(now.dir, () => true)) ? now.dir : undefined
  if (!redo) await dropBackup(now.dir)
  if (!r.lost) release(p, packages)
  return {
    ...(redo
      ? { redo }
      : {
          noRedo: backupOn()
            ? t('还原前磁盘上没有这些文件，不要了就删掉它')
            : t('备份关掉了，还原前的样子没有留：用版本管理还原'),
        }),
    reloaded: !!r.loaded.length && !r.lost,
    ...(r.lost && {
      reloadError: t(
        '磁盘上已经还原，但没等到编辑器重新加载的回复：{msg}。重启编辑器之前不要再保存这几个资源，免得把还原前的内容又写回去',
        { msg: r.lost },
      ),
    }),
    ...(await registerP4(p, files)),
  }
}

/** 又提交过、变回只读的先签出；已经在变更列表里的留在原处。返回这次签出的 */
async function openFiles(p: UeProject, files: string[]): Promise<string[]> {
  if (p.vcs !== 'p4' || !files.length) return []
  const plan = await p4SavePlan(p.root, files)
  const bad = plan.error || (await p4EditFiles(p.root, plan.edit))
  if (bad) throw new BridgeError(t('P4 签出失败：{msg}', { msg: bad }))
  return plan.edit
}

/** 删除时标记过删除的：文件回来了，改记成要提交的改动。都换好了才登记，没换成时变更列表不用动 */
async function registerP4(p: UeProject, files: string[]): Promise<{ vcsError?: string }> {
  if (p.vcs !== 'p4') return {}
  try {
    const plan = await p4SavePlan(p.root, files)
    const bad = plan.error || (await p4EditFiles(p.root, plan.edit)) || (await p4AddFiles(p.root, plan.add))
    return bad ? { vcsError: bad } : {}
  } catch (e) {
    return { vcsError: (e as Error).message }
  }
}

/** 名字不以 .uasset / .umap 结尾：编辑器盯着 Content 目录，会把它当成新资源 */
const tmpOf = (file: string) => `${file}.${uid()}.tmp`

/** 换名换不上时直接盖：有的程序开着文件，让写却不让换掉。盖到一半出错的由 putBack 换回去 */
async function place(tmp: string, file: string) {
  try {
    await retry(() => rename(tmp, file))
  } catch (e) {
    await copyFile(tmp, file).catch(() => {
      throw e
    })
  }
}

/** 先全部写到旁边的临时文件，都写成了再逐个换上：磁盘满、备份坏了在第一步就报错，正式文件一个都没动。done 记开始换了的 */
async function replaceAll(list: SwapFile[], done: string[]) {
  const tmps: string[] = []
  try {
    for (const f of list) {
      await mkdir(path.dirname(f.file), { recursive: true })
      const tmp = tmpOf(f.file)
      tmps.push(tmp)
      await f.put(tmp)
      // 备份的是签出前的只读文件时，拷出来也是只读的，编辑器接着存不进去
      await chmod(tmp, 0o644).catch(() => undefined)
    }
    for (const [i, f] of list.entries()) {
      done.push(f.file)
      await place(tmps[i], f.file)
    }
  } finally {
    for (const x of tmps) await rm(x, { force: true }).catch(() => undefined)
  }
}

/** 换回去：原来有的用留的底盖回来，原来没有的删掉。返回没换回去的 */
async function putBack(dir: string, files: string[]): Promise<string[]> {
  if (!files.length) return []
  const m = await readBackup(dir).catch(() => null)
  if (!m) return files
  const bad: string[] = []
  for (const f of m.files.filter((x) => files.includes(x.file))) {
    // 没换成的那个原样在那：再换一次照样换不进去，却会说成没能换回去
    if (await sameAs(f.file, f.before)) continue
    const tmp = tmpOf(f.file)
    try {
      if (!f.copy) await retry(() => rm(f.file, { force: true }))
      else {
        await copyFile(path.join(dir, f.copy), tmp)
        await place(tmp, f.file)
      }
    } catch {
      bad.push(f.file)
    } finally {
      await rm(tmp, { force: true }).catch(() => undefined)
    }
  }
  return bad
}

interface Reloaded {
  /** 哪个编辑器里哪些包（可能）已经按磁盘上的重新加载了 */
  loaded: { card: Card; packages: string[] }[]
  /** 编辑器明确不肯：原因 */
  refused?: string
  /** 没等到回复：原因 */
  lost?: string
}

async function reloadIn(cards: Card[], packages: string[]): Promise<Reloaded> {
  const out: Reloaded = { loaded: [] }
  for (const card of cards) {
    try {
      await rpc(card, 'asset.revert', { packages, force: true }, 120000, { write: true })
      out.loaded.push({ card, packages })
    } catch (e) {
      const { message, body, noReply } = e as BridgeError
      if (noReply) {
        out.loaded.push({ card, packages })
        out.lost = message
        continue
      }
      // 2.28 失败时不说哪几个已经加载了：当成都可能，换回去之后全部再加载一次
      const part = Array.isArray(body?.reverted) ? (body.reverted as string[]) : isOldBridge(card) ? packages : []
      if (part.length) out.loaded.push({ card, packages: part })
      return { ...out, refused: message }
    }
  }
  return out
}

/** 磁盘换回去之后，把已经加载成另一版的再加载一次；返回没能加载回来的 */
async function reloadBack(loaded: Reloaded['loaded'], list: Target[]): Promise<string[]> {
  const odd = new Set<string>()
  // 原来就没有的（撤回删除），换回去之后磁盘上又没了，没有可加载的
  const there = list.filter((f) => existsSync(f.file))
  for (const { card, packages } of loaded) {
    const again = there.filter(inside(packages)).map((f) => f.package)
    if (!again.length) continue
    await rpc(card, 'asset.revert', { packages: again, force: true }, 120000, { write: true }).catch(() =>
      again.forEach((x) => odd.add(x)),
    )
  }
  return [...odd]
}
