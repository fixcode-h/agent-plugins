import { record } from '../history.ts'
import { BridgeError, olderVersion, rpc, type Card } from '../instances.ts'
import type { UeProject } from '../types.ts'
import { t } from '../util.ts'

/**
 * 关后台编辑器之前先看里面有没有改了没保存的资源：它没有窗口，不会像普通编辑器那样弹框问要不要保存，
 * 以前直接结束进程，Agent 在里面改好、还没来得及保存的蓝图就没了（体检 RT-08）
 */
const RESCUE_SINCE = '2.29.0'

/** 有没保存的改动、没关：packages 给网页列出来再确认 */
export class UnsavedError extends BridgeError {
  packages: string[]
  constructor(message: string, packages: string[]) {
    super(message)
    this.packages = packages
  }
}

/**
 * 问不到里面有没有没保存的（卡死、正忙、停在断点）：不能当成没有，也不能当成普通报错——
 * 以前网页只认 UnsavedError，这种情况弹一句「没有回应」就完了，卡死的后台编辑器只能去任务管理器结束
 */
export class NoReplyError extends UnsavedError {
  constructor(message: string) {
    super(message, [])
  }
}

/** 里面改了没保存的包；问不到就抛 NoReplyError（可能正忙着，不能当成没有） */
export async function unsavedIn(card: Card): Promise<string[]> {
  try {
    const d = (await rpc(card, 'asset.dirty', {}, 15000)) as { items?: { package: string }[] }
    return (d.items ?? []).map((i) => i.package)
  } catch (e) {
    throw new NoReplyError(
      t('后台编辑器（PID {pid}）没有回应，不知道里面有没有没保存的改动，先没有关它：{msg}', {
        pid: card.pid,
        msg: (e as Error).message,
      }),
    )
  }
}

const names = (list: string[]) => list.slice(0, 10).join('\n') + (list.length > 10 ? `\n… +${list.length - 10}` : '')

/**
 * 另存没成过的进程 → 当时没保存的是哪几个。盯前台的那条隔半分钟就再试，同样那几个再存还是不成，
 * 而每试一次都把其余的包又另存一份到新目录，磁盘快满时正好把它填满
 */
const rescueFailed = new Map<number, { key: string; message: string }>()

/**
 * 能不能关。人点的（或 Agent 调工具）：有没保存的就不关，列出来让人决定；
 * 面板自己要关的（前台编辑器要起来、要编译）：先让它把没保存的另存一份到 Saved/UELink/Rescue，返回一句说明。
 * 面板自己要关却关不成时没有确认框可弹，报错里写明去哪处理，不然编译、启动都被它挡着却没有下一步。
 * retry：没人点、自动又试一次的，没保存的还是上次没存成的那几个就不再另存
 */
export async function beforeClose(
  p: UeProject,
  card: Card,
  asked: boolean,
  retry = false,
): Promise<string | undefined> {
  const list = await unsavedIn(card).catch((e: Error) => {
    if (asked || !(e instanceof NoReplyError)) throw e
    throw new NoReplyError(
      `${e.message}\n${t('到 UE 页「概览」点「目标」那一行的「后台」小块，可以强制关闭它（没保存的会丢）。')}`,
    )
  })
  if (!list.length) return undefined
  if (asked)
    throw new UnsavedError(
      `${t('后台编辑器里有 {n} 个资源改了没保存，关掉就没了：', { n: list.length })}\n${names(list)}`,
      list,
    )
  const where = () => t('到 UE 页「概览」点「目标」那一行的「后台」小块，可以保存或丢掉它们再关。')
  if (olderVersion(card.bridge || '0.0.0', RESCUE_SINCE))
    throw new UnsavedError(
      `${t('后台编辑器里有 {n} 个资源改了没保存，没有关它：', { n: list.length })}\n${names(list)}\n${where()}`,
      list,
    )
  const key = [...list].sort().join('\n')
  const last = rescueFailed.get(card.pid)
  if (retry && last?.key === key) throw new UnsavedError(last.message, list)
  const r = (await rpc(card, 'asset.rescue', { packages: list }, 60000).catch((e: Error) => {
    // 磁盘满、有包存不了：另存没成就不能关，和旧版一样交给人决定
    const message = `${t('后台编辑器里有 {n} 个资源改了没保存，另存也没成，没有关它：{msg}', { n: list.length, msg: e.message })}\n${names(list)}\n${where()}`
    rescueFailed.set(card.pid, { key, message })
    throw new UnsavedError(message, list)
  })) as { dir?: string; files?: unknown[] }
  rescueFailed.delete(card.pid)
  const note = t('关后台编辑器时有 {n} 个资源没保存，原文件没动，改过的样子另存到了 {dir}', {
    n: r.files?.length ?? list.length,
    dir: r.dir ?? '',
  })
  await record(p.id, {
    actor: { kind: 'user' },
    pid: card.pid,
    instanceKind: card.kind,
    op: 'asset.rescue',
    summary: `${note}\n${names(list)}`,
    ok: true,
    noUndo: t('要用就把里面的文件拷回 Content 里对应的位置'),
  })
  return note
}
