import { ppost } from './api.ts'
import { h, t } from './host.ts'

/** 换回旧文件的结果（撤回保存 / 删除、还原到这一版）：做成了也可能有要提醒的 */
export interface RestoreResult {
  restored?: unknown
  reloaded?: boolean
  /** 磁盘换好了，没等到编辑器说重新加载了没有 */
  reloadError?: string
  vcs?: { ok: boolean; error?: string }
  note?: string
}

/** 以前网页只看成没成：磁盘换好了、编辑器没重新加载也不说，接着在编辑器里一存又把坏的写回去 */
export function warnRestore(r: RestoreResult) {
  if (!r.restored) return
  const { toast } = h()
  if (r.reloadError) toast.error(r.reloadError)
  if (r.vcs?.error) toast.error(t('文件换好了，但 P4 里没登记上：{msg}', { msg: r.vcs.error }))
  if (r.note) toast.success(r.note)
}

/** 撤回操作记录里的一条（操作记录页、概览、对话右栏共用） */
export const undoItem = (project: string, id: string) => ppost<RestoreResult>(project, 'undo', { id }).then(warnRestore)
