import { GT_DOCS } from '../../gt-docs/bundle.gen.ts'
import { closest } from '../fixes/util.ts'
import { issue, type Check, type Issue } from './types.ts'

/**
 * 步骤字段拼错（timout、saveas、untill）：编辑器没开时 UE 的 gt.validate 查不到，跑起来才报 unknown_field。
 * 按打包的动作清单（UEKit 的 game-test-actions.json）认字段，只报「和某个合法字段只差一两个字」的——
 * 清单只列动作自己的参数，块、对象调用这些另有字段，不像拼错的不报，免得误报。
 * 说法和 UE 一样（不认识字段 X（可用：…）），validate 的 field-typo 改法照它改
 */
const byName = new Map(GT_DOCS.actions.map((a) => [a.name, a.params]))

export const fields: Check = {
  name: 'fields',
  summary: '步骤字段名拼错（按动作清单，只报像拼错的）',
  run({ steps }) {
    const out: Issue[] = []
    for (const s of steps) {
      const params = byName.get(String(s.step.action))
      if (!params) continue
      const allowed = [...GT_DOCS.common, ...params]
      for (const k of Object.keys(s.step)) {
        if (allowed.includes(k)) continue
        if (closest(k, allowed))
          out.push(
            issue(
              s,
              'unknown_field',
              `${String(s.step.action)} 不认识字段 ${k}（可用：${allowed.join('、')}）`,
              'warning',
            ),
          )
      }
    }
    return out
  },
}
