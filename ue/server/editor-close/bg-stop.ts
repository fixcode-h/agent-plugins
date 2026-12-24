import { closeBackground } from '../editor.ts'
import { liveCards } from '../instances.ts'
import { NoReplyError, UnsavedError } from '../safety/bg-dirty.ts'
import type { UeProject } from '../types.ts'
import { t } from '../util.ts'
import { closeInstance } from './close.ts'

/**
 * 网页上你点了关后台编辑器（目标行的「后台」小块、从 UE 页移除项目）：不能马上关时不报错，
 * 把是哪种情况带回去，网页弹框让你选（web/nav/close-background.tsx），带 discard 再来就直接关
 */
export type BgStop =
  | { ok: true }
  /** 里面有没保存的：保存再关，或丢掉 */
  | { ok: false; unsaved: string[] }
  /** 没有回应、关了没退：不知道有没有没保存的，只能强制关闭 */
  | { ok: false; unknown: true; reason: string }

export async function stopByUser(p: UeProject, discard: boolean): Promise<BgStop> {
  try {
    await closeBackground(p, 'user', { discard })
  } catch (e) {
    if (e instanceof NoReplyError) return { ok: false, unknown: true, reason: e.message }
    if (e instanceof UnsavedError) return { ok: false, unsaved: e.packages }
    throw e
  }
  // closeBackground 等 15 秒就返回，不管退没退：没退不能说关好了
  const left = (await liveCards(p.root)).find((x) => x.kind === 'background')
  if (!left) return { ok: true }
  if (!discard) return { ok: false, unknown: true, reason: t('后台编辑器 15 秒内没有退出') }
  // 你已经选了强制关闭。Windows 上前面那次就是直接结束；别的系统收到的是「请退出」，主循环卡死的永远轮不到处理它
  if (process.platform !== 'win32')
    try {
      process.kill(left.pid, 'SIGKILL')
    } catch {
      // 刚好退出了
    }
  // 连子进程一起结束、等它真的退出；结束不了（要管理员权限）会抛出原因
  await closeInstance(p, left.pid, true)
  return { ok: true }
}
