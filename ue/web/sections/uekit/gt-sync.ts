import type { Dispatch, SetStateAction } from 'react'
import { op } from '../../api.ts'
import type { RecordStatus } from './GtRecord.tsx'
import { editorRecordSupported } from './gt-editor-steps.ts'
import { loadJob, type GtJob } from './gt-run/types.ts'

/**
 * GameTest 页补取：运行和录制的状态平时只听推送（gt.job、gt.record），推送断过之后按 UE 现在的样子重来一遍。
 * 断的有两种：面板和 UE 之间（服务端 uekit/stream.ts 推 link），网页和面板之间（断线、后台标签页让出连接）
 */
export interface GtSync {
  project: string
  gtVersion?: string
  /** 装了 GameTest */
  installed?: boolean
  /** 有 UE 进程可问：没有时只重拉磁盘上的列表 */
  live: boolean
  /** 重拉脚本列表、最近运行、历史（磁盘上的） */
  reload: () => void
  setJob: Dispatch<SetStateAction<GtJob | undefined>>
  setRec: Dispatch<SetStateAction<RecordStatus | undefined>>
  setHandlerSource: (s: string | undefined) => void
  setLinked: (on: boolean) => void
}

/** 网页的推送断过又连上：linked 是现在面板连没连着 UE */
export function syncPage(c: GtSync, linked: boolean) {
  if (!c.installed) return
  c.reload()
  // 断开期间连上的：别的页面也在看这个项目时服务端早就连着了，不会再推一次 link。没连着的会推，不用管
  if (linked) c.setLinked(true)
  if (!c.live) return
  syncJob(c)
  syncRecord(c)
}

/** 断开期间可能已经跑完、换了一次、或开始了新的 */
function syncJob(c: GtSync) {
  void loadJob(c.project, 200)
    // 本来就没在显示作业时，只有正在跑的才显示出来（和进页面时一样）
    .then((j) => c.setJob((old) => (old || j.busy || j.batch ? j : old)))
    .catch(() => undefined)
}

/** 断的这段时间录制可能已经在 UE 工具栏上停了、或录了好几步 */
export function syncRecord(c: GtSync) {
  // editor：这次问的是录编辑器操作；页面在录的是另一种时不动它
  const take = (r: RecordStatus, editor: boolean) =>
    c.setRec((old) => {
      if (r.recording) return { ...r, last: r.last ?? old?.last }
      if (!old?.recording || (old.target === 'editor') !== editor) return old
      // 面板以为在录，UE 那边已经停了：退出录制界面
      c.reload()
      return undefined
    })
  void op<RecordStatus>(c.project, 'gt.record.status', { last: 200 })
    .then((r) => {
      c.setHandlerSource(r.handlerSource)
      take(r, false)
    })
    .catch(() => undefined)
  // 录编辑器操作：GameTest 1.11.0 起才有，旧版本不问
  if (editorRecordSupported(c.gtVersion))
    void op<RecordStatus>(c.project, 'gt.editrec.status', { last: 200 })
      .then((r) => take(r, true))
      .catch(() => undefined)
}
