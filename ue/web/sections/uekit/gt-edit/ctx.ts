import { createContext, useContext } from 'react'
import type { GtPath, GtRef, GtScript } from '../../../../shared/gt-script/index.ts'
import type { ApiItem } from '../gt-api/model.ts'
import type { GtStep as GtStepResult } from '../gt-run/types.ts'

/**
 * 编辑页里各部件共用的上下文：哪个项目、编辑器连没连着（连着才能「现在核对」、抓控件、列代码变量）、
 * 当前场景（补全 $名字）、接口清单（补全、条件里挑接口）。检查器、条件编辑器、表达式框都从这里取，不层层传参
 */
export interface EditCtx {
  project: string
  /** 场景根（相对项目根）：调用脚本挑文件、读 _api.json、_vars.json 用 */
  root: string
  /** 正在编辑的场景（相对场景根） */
  path?: string
  live: boolean
  doc?: GtScript
  apis: ApiItem[]
  /** _vars.json 的常用名 */
  aliases: string[]
  /** 检查器正在看的那一步（只选了一步时）：$变量 往前找「找对象」按它算先后 */
  at?: GtPath
  /** 改脚本「对象」里的一条（对象块点开抓取框改命名对象时用；只读时不给） */
  setObject?: (name: string, ref: GtRef) => void
  /** 在场景库里新建了脚本（乱点「存成脚本」）：重拉列表，左边马上能看到 */
  onCreated?: () => void
  /** 上次运行里这一步（按步骤 id）的结果：比图、性能这类检查器要显示上次的图和数字；没跑过或没有 id 时没有 */
  lastResult?: (id: string) => GtStepResult | undefined
  /** 上次运行的 runId：检查器里「接受为新基线」这类按钮做完要靠它重拉 */
  lastRunId?: string
}

export const EditContext = createContext<EditCtx>({ project: '', root: '', live: false, apis: [], aliases: [] })

export const useEditCtx = () => useContext(EditContext)
