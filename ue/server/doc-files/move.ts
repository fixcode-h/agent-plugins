import { chmod, copyFile, mkdir, readdir, rename, rm, stat } from 'node:fs/promises'
import path from 'node:path'
import type { P4Run } from '@panel/server/vcs/p4-plan'
import { c, exists } from '../util.ts'
import { noteUntracked } from './untracked.ts'

/**
 * 文档根里的文件、文件夹改名（移动）、删除、整个目录并过来：磁盘上照做，在 P4 工作区里再记成 p4 move / delete / add
 * （进默认变更列表，不提交；本来就在某个变更列表里打开着的，留在那个列表）。以前只动磁盘：库里的旧文件一直在，
 * 同事更新下来还是旧名字。面板的写入口只管单个文本文件的 edit / add，这里用面板开放的 p4Runner 和签出规则补上这几种。
 *
 * P4 那边一律用 -k（只改服务器上的记录，不动本地文件）：磁盘操作由这里做，P4 连不上、文件不在库里时改名和删除照样成功。
 * P4 没记上时记下原因（untracked.ts），页面上告诉用户——不说的话改名看着成功了，提交时才发现库里还是旧的
 */

/** 命令行一次最多带这么多个文件：Windows 上一条命令最长 32K 字符 */
const CHUNK = 50

/** 一个 P4 认识的文件：在库里并且本地同步过，或者已经打开着（新加的、改名来的） */
interface Known {
  file: string
  /** edit / add / move/add……；没打开是空的 */
  action: string
  /** 打开着时在哪个变更列表：default 或编号 */
  change: string
  /** 改名来的（move/add）：原来那个文件的库路径 */
  movedFrom: string
}

/** p4 的路径里 @ # % * 是版本号和通配符，文件名里有时要写成 %40 这样 */
const esc = (p: string) => p.replace(/[%@#*]/g, (x) => `%${x.charCodeAt(0).toString(16).toUpperCase()}`)
/** 一个文件，或者文件夹下的全部 */
const spec = (abs: string, dir: boolean) => (dir ? `${esc(abs)}/...` : esc(abs))
const why = (list: (string | undefined)[]) => list.filter(Boolean).join('；')
/** 报错一行一条、去掉缩进：和面板 writeTracked 的写法一样，同一件事才合得成一条（untracked.ts） */
const lines = (s: string) =>
  s
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)

const p4Mods = () =>
  Promise.all([
    import('@panel/server/vcs/detect'),
    import('@panel/server/p4-split'),
    import('@panel/server/vcs/p4-plan'),
  ]).catch(() => undefined) // 单测直接 node --test 时没有 @panel

type Mods = NonNullable<Awaited<ReturnType<typeof p4Mods>>>

/** 这个进程里删掉、改名走的位置：文件又冒出来时（UE 里重录了同名脚本）下一次存盘顺带查一下。模块状态：丢了只是少查一次 */
const dropped = new Set<string>()
const slotKey = (abs: string) => path.resolve(abs).toLowerCase()
const markDropped = (files: Known[] = []) => files.forEach((f) => dropped.add(slotKey(f.file)))

/** 一个 P4 工作区目录：里面的方法都返回出错原因（没有就是成功） */
class P4 {
  private run: P4Run
  private mods: Mods
  constructor(mods: Mods, cwd: string) {
    this.mods = mods
    this.run = mods[1].p4Runner(cwd)
  }

  private async fstat(what: string) {
    // depotFile 用不上也要带：parseZtag 靠每条记录开头那个键分条，不带的话改过名的文件是 movedFile 开头，会并进上一条
    const fields = 'depotFile,clientFile,headAction,haveRev,action,change,movedFile'
    const r = await this.run(['-ztag', 'fstat', '-T', fields, what])
    return { recs: this.mods[1].parseZtag(r.out), err: r.err }
  }

  /** P4 认识 abs（或它下面）的哪些文件；问不到（连不上、没登录）时 error 是原因 */
  async known(abs: string, dir: boolean): Promise<{ files: Known[]; error?: string }> {
    const r = await this.fstat(spec(abs, dir))
    const files: Known[] = []
    for (const x of r.recs) {
      const gone = /delete/.test(x.action ?? x.headAction ?? '')
      if (!x.clientFile || gone || (!x.action && !x.haveRev)) continue
      files.push({ file: x.clientFile, action: x.action ?? '', change: x.change ?? '', movedFrom: x.movedFile ?? '' })
    }
    const bad = lines(r.err).filter((l) => !this.mods[2].P4_NOT_OURS.test(l) && !/no such file/i.test(l))
    return { files, ...(!files.length && bad.length ? { error: bad.join('；') } : {}) }
  }

  /** 退出码不可靠：几个文件没办成 p4 也常常退 0；「can't move / delete …」还写在 stdout 上，两边都要看 */
  async cmd(head: string[], files: string[]) {
    const bad: string[] = []
    for (let i = 0; i < files.length; i += CHUNK) {
      const r = await this.run([...head, ...files.slice(i, i + CHUNK)])
      const refused = lines(r.out).filter((l) => l.includes(" - can't "))
      bad.push(why([...lines(r.err), ...refused]) || (r.ok ? '' : r.out.trim()))
    }
    return why(bad)
  }

  /** 签出 / 新增进默认变更列表：被 .p4ignore 忽略的、不归这个工作区管的不算错（面板的规则） */
  async open(verb: 'edit' | 'add', files: string[]) {
    const bad: (string | undefined)[] = []
    for (let i = 0; i < files.length; i += CHUNK)
      bad.push(await this.mods[2].p4Open(this.run, verb, files.slice(i, i + CHUNK).map(esc)))
    return why(bad)
  }

  /** 记成删除：打开着的先取消（只取消记录），再标删除，留在原来的变更列表里。改名来的删掉的是原来那个文件 */
  async drop(files: Known[]) {
    const opened = files.filter((f) => f.action).map((f) => esc(f.file))
    const bad = [await this.cmd(['revert', '-k'], opened)]
    const byChange = new Map<string, string[]>()
    for (const f of files) {
      // 只在本地 add 过、还没提交的：取消打开就够了，库里没有这个文件
      if (/add|branch/.test(f.action) && !f.movedFrom) continue
      const change = f.change || 'default'
      // movedFile 是库路径，p4 给的时候已经转义过
      byChange.set(change, [...(byChange.get(change) ?? []), f.movedFrom || esc(f.file)])
    }
    for (const [change, list] of byChange) bad.push(await this.cmd(['delete', '-k', '-c', change], list))
    return why(bad)
  }

  /**
   * 又有新内容的位置，P4 里还挂着没提交的删除（刚删掉又建同名的、改名走了又把别的改成这个名字）：改记成对它的改动。
   * 不管的话 p4 add / move 不肯、只在 stdout 上说一句，提交时库里照样删掉，新内容只在本机
   */
  async revive(file: string) {
    const x = (await this.fstat(esc(file))).recs[0]
    dropped.delete(slotKey(file))
    if (!/delete/.test(x?.action ?? '')) return ''
    const change = x.change || 'default'
    // 改名走的（move/delete）只能从新名字那头取消，两头一起退；新名字那份再记成新增，内容照样交得上去，只是历史不连着。
    // movedFile 是库路径，p4 给的时候已经转义过
    const to = x.action === 'move/delete' ? x.movedFile : ''
    return why([
      await this.cmd(['revert', '-k'], [to || esc(file)]),
      to ? await this.cmd(['add', '-c', change], [to]) : '',
      await this.cmd(['edit', '-c', change], [esc(file)]),
    ])
  }

  /**
   * 记成改名。p4 move 不肯的（新位置那个文件刚标了删除、还没提交）记成「旧的删除 + 新的改动」：
   * 内容一样能交上去，只是历史不连着。不用 -f：它会盖过去，但旧文件留在库里
   */
  async move(from: string, to: string, dir: boolean) {
    const failed = await this.cmd(['move', '-k', spec(from, dir)], [spec(to, dir)])
    if (!failed) return ''
    // 没移成的还按原来的名字打开着；一个都没有就是全移好了，p4 说的是文件夹里早就标了删除、本来就不用移的那些
    const left = await this.known(from, dir)
    if (left.error) return failed
    const bad: string[] = []
    for (const f of left.files) {
      const dest = dir ? path.join(to, path.relative(from, f.file)) : to
      bad.push(await this.drop([f]), await this.revive(dest))
      const plan = await this.mods[2].p4WritePlan(this.run, [dest])
      bad.push(plan.error ?? '', await this.open('edit', plan.edit), await this.open('add', plan.add))
    }
    return why(bad)
  }
}

/** 不在 P4 工作区里返回 undefined：一个 p4 命令都不跑。在上一级目录里跑：abs 自己可能马上要改名、删掉 */
async function p4Of(abs: string): Promise<P4 | undefined> {
  const mods = await p4Mods()
  const cwd = path.dirname(abs)
  const vcs = await mods?.[0].detectVcs(cwd).catch(() => undefined)
  return mods && vcs?.vcs === 'p4' ? new P4(mods, cwd) : undefined
}

/** 没记进 P4 的写一笔日志，原因记给办这件事的那次请求、工具调用（untracked.ts） */
function said(reason: string, what: string, abs: string) {
  if (!reason) return
  noteUntracked(abs, reason)
  try {
    c().log?.warn(`UE：${what}没记进 P4`, { why: reason })
  } catch {
    // 没激活（单测）：没有日志可写
  }
}

/** 目录下（含子目录）的全部文件，绝对路径 */
const filesIn = async (dir: string) =>
  (await readdir(dir, { withFileTypes: true, recursive: true }))
    .filter((e) => e.isFile())
    .map((e) => path.join(e.parentPath, e.name))

/** 改名或移动一个文件 / 文件夹。磁盘上改不了抛错；改好了、只是 P4 没记上的见 untracked.ts */
export async function moveDocPath(from: string, to: string): Promise<void> {
  const dir = (await stat(from)).isDirectory()
  const p4 = await p4Of(from)
  const st = await p4?.known(from, dir)
  // 先签出再改名：p4 move 只认打开着的文件，签出还会去掉只读——改完名接着要改里面的 name、call
  const closed = (st?.files ?? []).filter((f) => !f.action).map((f) => f.file)
  const checkout = (await p4?.open('edit', closed)) ?? ''
  try {
    await rename(from, to)
  } catch (e) {
    // 没改成名：刚签出的退回去（-a 只退没改过的），不留一串没改动的文件在变更列表里
    await p4?.cmd(['revert', '-a'], closed.map(esc))
    throw e
  }
  // P4 没签出来的还是只读，而新位置库里没有、以后也签不出来：不去掉只读，Windows 上这份就再也存不进去
  if (st?.error || checkout)
    for (const f of dir ? await filesIn(to) : [to]) await chmod(f, 0o644).catch(() => undefined)
  const moved = p4 && st?.files.length ? await p4.move(from, to, dir) : ''
  markDropped(st?.files)
  said(why([st?.error, checkout, moved]), '改名', to)
}

/** 这个位置可能挂着没提交的删除：刚新建出来的，或者这个进程里标过删除的 */
export const maybeDropped = (abs: string) => !exists(abs) || dropped.has(slotKey(abs))

/** 写完一份 maybeDropped 的文件后调：P4 里还标着删除的改记成改动（见 P4.revive） */
export async function reviveDocPath(abs: string): Promise<void> {
  const p4 = await p4Of(abs)
  if (p4) said(await p4.revive(abs), '重新建的文件', abs)
}

/** 删一个文件 / 文件夹（连同里面的全部）。磁盘上删不掉抛错；删掉了、只是 P4 没记上的见 untracked.ts */
export async function removeDocPath(abs: string): Promise<void> {
  const dir = (await stat(abs)).isDirectory()
  const p4 = await p4Of(abs)
  const st = await p4?.known(abs, dir)
  await rm(abs, { recursive: dir })
  const failed = st?.files.length ? await p4?.drop(st.files) : ''
  markDropped(st?.files)
  said(why([st?.error, failed]), '删除', abs)
}

/**
 * 把一个目录并进文档根：同名文件不覆盖，新拷过来的在 P4 工作区里记成新增。
 * 拷来的去掉只读：旧位置在 P4 里没签出的文件是只读的，带着只读拷过来、又不在库里，之后就再也存不进去
 */
export async function copyIntoDocs(from: string, to: string): Promise<void> {
  const fresh: string[] = []
  for (const src of await filesIn(from)) {
    const dest = path.join(to, path.relative(from, src))
    if (exists(dest)) continue
    await mkdir(path.dirname(dest), { recursive: true })
    await copyFile(src, dest)
    await chmod(dest, 0o644)
    fresh.push(dest)
  }
  if (fresh.length) said((await (await p4Of(fresh[0]))?.open('add', fresh)) ?? '', '搬过来的文件', to)
}
