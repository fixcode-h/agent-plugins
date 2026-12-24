import { scenarioRoot } from '../gt-disk.ts'
import { findCovers } from './find.ts'
import { notePass } from './state.ts'

/** ue_gametest look what=covers changed=[…]：改过的文件 → 覆盖它们的回归脚本（读磁盘，编辑器没开也能查） */
export async function gtCovers(projectRoot: string, a: Record<string, unknown>) {
  const changed = Array.isArray(a.changed) ? a.changed.filter((x): x is string => typeof x === 'string' && !!x) : []
  if (!changed.length)
    return {
      error:
        'look what=covers 要给 changed：改过的文件路径数组（相对项目根），例如 ["Content/Script/Clink/ClinkSystem.lua"]',
    }
  const hits = await findCovers(projectRoot, await scenarioRoot(projectRoot), changed)
  return {
    count: hits.length,
    items: hits,
    ...(hits.length
      ? {
          next: '用户要在游戏里验证时用这份脚本：ue_gametest action=run scenario=<上面的 scenario>，job 等结果（用户没要求就不跑）；by=tags 的是按模块名猜的，多半不相干，先看一眼脚本是不是测这块',
        }
      : {
          note: '没有回归脚本覆盖这些文件：先 look what=scenarios 按模块名找一遍；确实没有再按 ue-gametest-authoring 技能考虑新写',
        }),
  }
}

/** job / report 有结论时记下这份脚本通过没有：覆盖钩子据此判断改完之后跑过没有 */
export function notePassOf(projectId: string, r: Record<string, unknown>) {
  if (r.offline === true || r.busy === true || typeof r.succeeded !== 'boolean' || r.outcome === 'aborted') return
  if (Array.isArray(r.patched) && r.patched.length) return
  const scenario = typeof r.scenario === 'string' ? r.scenario : ''
  notePass(projectId, scenario, r.succeeded)
}
