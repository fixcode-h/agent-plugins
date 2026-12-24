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

/** 里面改了没保存的包；问不到就抛错（可能正忙着，不能当成没有） */
export async function unsavedIn(card: Card): Promise<string[]> {
  try {
    const d = (await rpc(card, 'asset.dirty', {}, 15000)) as { items?: { package: string }[] }
    return (d.items ?? []).map((i) => i.package)
  } catch (e) {
    throw new BridgeError(
      t('后台编辑器（PID {pid}）没有回应，不知道里面有没有没保存的改动，先没有关它：{msg}', {
        pid: card.pid,
        msg: (e as Error).message,
      }),
    )
  }
}

const names = (list: string[]) => list.slice(0, 10).join('\n') + (list.length > 10 ? `\n… +${list.length - 10}` : '')

/**
 * 能不能关。人点的（或 Agent 调工具）：有没保存的就不关，列出来让人决定；
 * 面板自己要关的（前台编辑器要起来、要编译）：先让它把没保存的另存一份到 Saved/UELink/Rescue，返回一句说明
 */
export async function beforeClose(p: UeProject, card: Card, asked: boolean): Promise<string | undefined> {
  const list = await unsavedIn(card)
  if (!list.length) return undefined
  if (asked)
    throw new UnsavedError(
      `${t('后台编辑器里有 {n} 个资源改了没保存，关掉就没了：', { n: list.length })}\n${names(list)}`,
      list,
    )
  if (olderVersion(card.bridge || '0.0.0', RESCUE_SINCE))
    throw new UnsavedError(
      `${t('后台编辑器里有 {n} 个资源改了没保存，先保存或放弃它们，再做这一步：', { n: list.length })}\n${names(list)}`,
      list,
    )
  const r = (await rpc(card, 'asset.rescue', { packages: list }, 60000)) as { dir?: string; files?: unknown[] }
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
