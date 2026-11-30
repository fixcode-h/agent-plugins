import { getAt, oldPathHint } from '../../../../shared/gt-script/index.ts'
import type { Fixer } from './types.ts'
import { parsePath, setAt } from './util.ts'

/** v4 的路径写法（@self.X、@部件.X、@lua.X、开头 :状态）→ v5，和校验报 path_old 时给的新写法是同一个函数 */
export const pathOld: Fixer = {
  name: 'path-old',
  codes: ['path_old'],
  fix({ doc }, issue) {
    const at = parsePath(issue.path)
    const from = getAt(doc, at)
    if (typeof from !== 'string') return []
    const to = oldPathHint(from)
    if (to === undefined || to === from || !setAt(doc, at, to)) return []
    // 「@部件.X」离线分不出哪几段是部件，按「最后一段之前都是部件」改的，要核一下
    const guess = !/^@(self|lua|itemlua)\b/i.test(from) && !from.startsWith(':')
    return [
      {
        ...(issue.id ? { id: issue.id } : {}),
        path: issue.path,
        code: issue.code,
        from,
        to,
        ...(guess ? { review: '按「最后一段之前都是部件」改的，部件名不对时用 look what=props 核一下' } : {}),
      },
    ]
  },
}
