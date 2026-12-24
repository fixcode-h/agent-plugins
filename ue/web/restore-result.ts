import type { SaveOutcome } from '../server/safety/save.ts'
import { ppost } from './api.ts'
import { reloadDirty } from './asset-dirty/store.ts'
import { h, t } from './host.ts'

/** 换回旧文件的结果（撤回保存 / 删除、还原到这一版）：做成了也可能有要提醒的 */
export interface RestoreResult {
  restored?: unknown
  reloaded?: boolean
  /** 磁盘换好了，没等到编辑器说重新加载了没有 */
  reloadError?: string
  vcs?: { ok: boolean; error?: string }
  note?: string
  /** 撤回了，但这一步之前存过盘：磁盘上还是撤之前的版本，要再存一次（UELink 2.29 起）；批量撤回的是哪几个包合在一起 */
  needSavePackages?: string[]
}

/** 以前网页只看成没成：磁盘换好了、编辑器没重新加载也不说，接着在编辑器里一存又把坏的写回去 */
export function warnRestore(r: RestoreResult) {
  if (!r.restored) return
  const { toast } = h()
  if (r.reloadError) toast.error(r.reloadError)
  if (r.vcs?.error) toast.error(t('文件换好了，但 P4 里没登记上：{msg}', { msg: r.vcs.error }))
  if (r.note) toast.success(r.note)
}

/** 带按钮的提示多留一会儿：看完、想好再点来得及；错过了也还在「当前修改」里，照样能存 */
const ACTION_MS = 30_000

/** 撤回之后再存一次：和「当前修改」的保存同一条路，先编译、全过才写盘；没编过的问要不要照样存 */
async function saveAgain(project: string, packages: string[], compile = true) {
  const { toast } = h()
  toast.message(t('保存中…'))
  try {
    const r = await ppost<SaveOutcome>(project, 'assets/save', { packages, compile })
    if (r.state === 'blocked')
      return toast.error(t('有蓝图编不过，没有保存'), {
        // 原因是一个蓝图一行，挤成一段分不清是哪几个
        description: r.message,
        descriptionClassName: 'ue:whitespace-pre-line ue:break-words',
        duration: ACTION_MS,
        action: { label: t('不管编译，照样保存'), onClick: () => void saveAgain(project, packages, false) },
      })
    toast.success(t('已保存'))
    reloadDirty()
  } catch (e) {
    toast.error((e as Error).message)
  }
}

/** 撤回操作记录里的一条（操作记录页、概览、对话右栏共用） */
export async function undoItem(project: string, id: string) {
  const r = await ppost<RestoreResult>(project, 'undo', { id })
  const { toast } = h()
  warnRestore(r)
  // 用户自己在编辑器里撤过的：这次什么都没做，说一声
  if (!r.restored && r.note) toast.success(r.note)
  const packages = r.needSavePackages ?? []
  if (!packages.length) return
  toast.warning(
    packages.length === 1
      ? t('已经撤回，但这一步之前存过盘，要再保存一次')
      : t('已经撤回，但有 {n} 个资源之前存过盘，要再保存一次', { n: packages.length }),
    {
      description: t('磁盘上还是撤回之前的版本，不保存的话关掉编辑器就又回来了'),
      duration: ACTION_MS,
      action: { label: t('保存'), onClick: () => void saveAgain(project, packages) },
    },
  )
}
