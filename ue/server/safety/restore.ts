import { existsSync } from 'node:fs'
import { copyFile } from 'node:fs/promises'
import path from 'node:path'
import { record } from '../history.ts'
import { BridgeError } from '../instances.ts'
import type { OpCtx } from '../ops.ts'
import type { UeProject } from '../types.ts'
import { t } from '../util.ts'
import { backupRoot, holdBackup, readBackup, sameAs, sameContent, type BackupFile, type Manifest } from './backup.ts'
import { isExternalPackage } from './external.ts'
import { endWork, startWork, type Work } from './owners.ts'
import { checkPerms } from './perms.ts'
import { checkReload, swapFiles, swapReport, type SwapResult } from './swap.ts'
import { packageOf } from './targets.ts'
import { RESTORE_OP } from './touched.ts'

/** 用写盘前留的备份（backup.ts）还原：撤回保存、撤回删除，还原错了再换回来。换文件、让编辑器重新加载在 swap.ts */

/** 操作记录里撤回一次保存 / 删除 / 还原（actions.ts 的 undo）。Agent 要先过权限：和做那件事本身同一档 */
export async function undoWrite(ctx: OpCtx, dir: string) {
  let work: Work | undefined
  try {
    const { redo, noRedo, ...res } = await restoreBackup(ctx.project, dir, {
      confirm: async (why, packages) => {
        await askRestore(ctx, why, packages)
        // 从换文件到编辑器重新加载完，别的对话不能改这几个（正在改的也等它改完）：夹在中间的改动会被重新加载丢掉
        work = startWork(ctx, packages)
      },
    })
    await recordRestore(ctx, res.restored.join(', '), { redo, noRedo, reloadError: res.reloadError })
    return res
  } finally {
    if (work) endWork(work)
  }
}

/** 还原也是一次写盘：以前 Agent 撤回不经过权限，「保存前问我」的项目里磁盘上的文件被它换掉了也不问 */
async function askRestore(ctx: OpCtx, why: Manifest['why'], packages: string[]) {
  const del = why === 'delete'
  const { confirm } = ctx
  // 权限那边的卡写的是「要保存 / 要删除」，这里做的正相反，换成说得对的标题
  const title = del
    ? t('Agent 要撤回一次删除，把文件放回磁盘')
    : t('Agent 要撤回一次写盘，把磁盘上的文件换回之前的样子')
  const retitled: OpCtx = {
    ...ctx,
    ...(confirm && {
      confirm: (req) => confirm(['save', 'delete'].includes(req.rule ?? '') ? { ...req, title } : req),
    }),
  }
  await checkPerms(
    retitled,
    del ? 'asset.delete' : 'asset.save',
    del ? 'delete' : 'save',
    { packages },
    `${del ? t('放回磁盘') : t('换回那次写盘之前的样子')}\n${packages.join('\n')}`,
  )
}

/** 还原也记一条：还原前的样子留了一份，能再换回来 */
export async function recordRestore(
  ctx: OpCtx,
  summary: string,
  r: Pick<SwapResult, 'redo' | 'noRedo' | 'reloadError'>,
) {
  await record(ctx.project.id, {
    actor: ctx.actor,
    op: RESTORE_OP,
    summary: r.reloadError ? `${summary}\n${r.reloadError}` : summary,
    ok: true,
    ...(r.redo ? { undo: { op: RESTORE_OP, args: { dir: r.redo } } } : { noUndo: r.noRedo }),
  })
}

export interface RestoreOptions {
  /** 核对都过了、还没动磁盘时调：Agent 撤回先按权限问用户，抛错就不还原 */
  confirm?: (why: Manifest['why'], packages: string[]) => Promise<void>
}

/** 核对这份备份还能不能用、编辑器肯不肯，再换；不能时一个文件都不动，说清原因 */
export async function restoreBackup(p: UeProject, dir: string, opts: RestoreOptions = {}) {
  // 记录里的目录只认这个项目自己的备份目录下面的，别的路径一律不碰
  if (path.dirname(path.resolve(dir)) !== path.resolve(backupRoot(p.root)))
    throw new BridgeError(t('这份备份不在项目的 Saved/UELink/Backup 里，没有还原'))
  return holdBackup(dir, async () => {
    const m = await readBackup(dir)
    if (!m) throw new BridgeError(t('备份已经清掉了（超过保留天数或总大小），用版本管理还原'))
    if (!m.files.some((f) => f.copy))
      throw new BridgeError(t('保存前磁盘上没有这些文件（新资源），没有可还原的版本：不要了就删掉它'))
    const ready = async () => {
      const files = await toRestore(m, dir)
      return { files, cards: await checkReload(p, files) }
    }
    let now = await ready()
    if (opts.confirm) {
      await opts.confirm(
        m.why,
        now.files.map((f) => f.package),
      )
      // 确认卡可能挂了很久：这期间开了 PIE、又改过文件的，重新查一遍
      now = await ready()
    }
    const r = await swapFiles(
      p,
      now.cards,
      now.files.map((f) => ({ ...f, put: (tmp) => copyFile(path.join(dir, f.copy!), tmp) })),
    )
    return {
      restored: now.files.map((f) => f.package),
      why: m.why,
      ...(r.redo && { redo: r.redo }),
      ...(r.noRedo && { noRedo: r.noRedo }),
      ...swapReport(r),
      ...noteOf(m, now.files, now.cards.length > 0),
    }
  })
}

/** 要还原哪些：之后又变过的不能盖掉，整份不还原 */
async function toRestore(m: Manifest, dir: string): Promise<BackupFile[]> {
  const back = m.files.filter((f) => f.copy).map((f) => ({ ...f, package: packageOf(f.package) }))
  const changed: BackupFile[] = []
  if (m.unsure) {
    // 那次没等到回复，没有「写完的样子」可核对：和备份不一样的就是写进去了的
    for (const f of back) if (!(await sameContent(f.file, path.join(dir, f.copy!)))) changed.push(f)
    if (changed.length) return changed
    throw new BridgeError(
      t(
        '不用还原：那次没等到 UE 回复，这些文件到现在还是那次之前的样子，没有写进去。UE 要是还卡着，等它恢复后再看一次',
      ),
    )
  }
  for (const f of back) if (!(await sameAs(f.file, f.after))) changed.push(f)
  if (changed.length)
    throw new BridgeError(
      t('这些文件在那次写盘之后又变过，没有还原（免得盖掉后来的改动）：{list}。先撤回后面那次，或用版本管理还原', {
        list: changed
          .slice(0, 10)
          .map((f) => f.package)
          .join('、'),
      }),
    )
  return back
}

function noteOf(m: Manifest, files: BackupFile[], live: boolean): { note?: string } {
  const left = m.files.filter((f) => !f.copy)
  const fresh = left.filter((f) => !f.before && existsSync(f.file)).map((f) => f.package)
  const big = left.filter((f) => f.before).map((f) => f.package)
  const notes = [
    fresh.length ? t('这些是那次新建的，没有旧版本，留着没动：{list}', { list: fresh.join('、') }) : '',
    big.length ? t('这几个太大，那次没有留备份，没有还原：{list}', { list: big.join('、') }) : '',
    m.unsure ? t('那次没等到 UE 回复，核对不了之后有没有再改过；还原前的样子另留了一份，能换回来') : '',
    live && files.some((f) => isExternalPackage(f.package))
      ? t('Actor 各自存成文件的关卡，编辑器里要是正开着用到它的图（子关卡、关卡实例），重新打开那张图再接着改')
      : '',
  ].filter(Boolean)
  return notes.length ? { note: notes.join('\n') } : {}
}
