import type { Fixer } from './types.ts'
import { stepOf } from './util.ts'

/** 落在控件上的动作（click、type、set…）把 obj / part 平铺在步骤上：收进 target: {obj, part} */
export const targetFlat: Fixer = {
  name: 'target-flat',
  codes: ['param_missing'],
  fix({ doc }, issue) {
    if (!/(^|\.)target$/.test(issue.path)) return []
    const step = stepOf(doc, issue)
    if (!step || step.target !== undefined || step.obj === undefined) return []
    const target: Record<string, unknown> = { obj: step.obj }
    if (step.part !== undefined) target.part = step.part
    // 重建字段表：去掉平铺的 obj / part，target 放在 action 后面
    const rest = Object.entries(step).filter(([k]) => k !== 'obj' && k !== 'part')
    for (const k of Object.keys(step)) Reflect.deleteProperty(step, k)
    for (const [k, v] of rest) {
      step[k] = v
      if (k === 'action') step.target = target
    }
    return [
      {
        ...(issue.id ? { id: issue.id } : {}),
        path: issue.path,
        code: issue.code,
        from: 'obj / part 平铺在步骤上',
        to: target,
      },
    ]
  },
}
