import { actions } from './actions.ts'
import { apis } from './apis.ts'
import { calls } from './calls.ts'
import { exprs } from './exprs.ts'
import { fields } from './fields.ts'
import { ids } from './ids.ts'
import { lua } from './lua.ts'
import { luacode } from './luacode.ts'
import { notes } from './notes.ts'
import { refs } from './refs.ts'
import { shape } from './shape.ts'
import { style } from './style/index.ts'
import { unsupported } from './unsupported.ts'
import type { Check } from './types.ts'
import { vars } from './vars.ts'

/**
 * 离线校验的检查表：加一种检查就加一个文件、在这里注册一行。
 * panelOnly：编辑器开着时也要跑的（UE 的 gt.validate 看不到面板这边的东西：Lua 文件、_api.json 的 lua 段）
 */
const table: { check: Check; panelOnly?: boolean }[] = [
  { check: shape },
  { check: ids },
  { check: refs },
  { check: actions },
  // 字段拼错按打包的动作清单查；编辑器开着时 UE 的 gt.validate 自己报 unknown_field
  { check: fields },
  { check: calls },
  { check: vars },
  { check: exprs },
  { check: apis },
  { check: unsupported },
  { check: lua, panelOnly: true },
  // 函数库、项目里的旧测试接口目录在面板这边，UE 的 gt.validate 看不到
  { check: luacode, panelOnly: true },
  // UE 的 gt.validate 不查 title / note（面板这边的约定），编辑器开着时也要跑
  { check: notes, panelOnly: true },
  // 写法建议只看脚本本身，编辑器开着时 UE 的 gt.validate 不查这些
  { check: style, panelOnly: true },
]

export function registerCheck(check: Check, panelOnly = false) {
  table.push({ check, panelOnly })
}

export const offlineChecks = () => table.map((x) => x.check)
export const panelOnlyChecks = () => table.filter((x) => x.panelOnly).map((x) => x.check)
