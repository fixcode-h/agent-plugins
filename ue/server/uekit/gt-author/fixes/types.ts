import type { GtScript } from '../../../../shared/gt-script/index.ts'

/**
 * validate 的修复草稿（设计稿 A2）：能机械改掉的错（旧路径写法、拼错的字段名、拼错的 $变量、click 把 obj 平铺在步骤上、
 * 没写 title）直接给出改法，Agent 一次 edit 套上，或 validate fix=true 自动套。
 * 一种改法一个文件，注册进 fixes/index.ts 的表；主流程只按 code 找改法，不按名字写分支。
 */
export interface FixIssue {
  id?: string
  path: string
  code: string
  message: string
}

/** 改了什么：给 Agent 看的 diff，一项一处 */
export interface FixChange {
  id?: string
  path: string
  code: string
  from?: unknown
  to?: unknown
  /** 要 Agent 再看一眼的（例如按动作起的 title 草稿） */
  review?: string
}

export interface FixCtx {
  /** 正在改的副本（改法直接改它） */
  doc: GtScript
}

export interface Fixer {
  name: string
  /** 处理哪些错误码 */
  codes: string[]
  /** 改得了就改 ctx.doc 并返回改了什么；改不了返回空数组（不猜） */
  fix: (ctx: FixCtx, issue: FixIssue) => FixChange[]
}
