import { ueDocFile } from '../doc-root.ts'
import type { UeProject } from '../types.ts'
import { readSharedLuaBuild } from '../lua-build/store.ts'
import { writeDocJson } from '../doc-files/write.ts'
import { c, readJson } from '../util.ts'

/**
 * Lua 设置（「权限与设置 → Lua」，用户 2026-11-21：Lua 相关的都放 UE 插件设置里，扩展到整个 UE 插件）。
 * 存项目文档根的 AgentPanel/UE/lua.json（团队共用，一个人配好全组用，和 Lua 编译的共用部分一样）。
 * 各项留空 = 自动。连上某个 UE 进程时由 ensureLuaConfig 下发给 UELink（lua.config，UELink 2.20 起），
 * UELink 再存进 Saved/UELink/lua-config.json，没连面板跑的 GameTest 也用得上。
 */
export interface LuaSettings {
  /** 纯 Lua 实例上写着自己类（模块路径）的字段，如 SubModulePath */
  classFields: string[]
  /** 从哪些变量开始找纯 Lua 实例（_G.GameApp.Modules）；空 = 走整个 Lua 堆 */
  roots: string[]
  /** 纯 Lua 实例的显示名字段，如 SubModuleName */
  nameFields: string[]
  /** UnLua 实例表里放 UObject 的字段名；空 = Object */
  objectKey: string
  /** 走堆最多看多少个表 / 函数；0 = 默认（20 万） */
  maxVisit: number
}

export const DEFAULT_LUA_SETTINGS: LuaSettings = {
  classFields: [],
  roots: [],
  nameFields: [],
  objectKey: '',
  maxVisit: 0,
}

type P = Pick<UeProject, 'id' | 'root'>

export const luaSettingsFile = (p: P) => ueDocFile(p, 'lua.json')

const list = (v: unknown) =>
  [
    ...new Set(
      (Array.isArray(v) ? v : typeof v === 'string' ? v.split(/[\n,，]/) : [])
        .map((x) => String(x).trim())
        .filter(Boolean),
    ),
  ].slice(0, 20)

export function normalizeLuaSettings(raw: unknown): LuaSettings {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const max = Math.round(Number(o.maxVisit) || 0)
  return {
    classFields: list(o.classFields),
    roots: list(o.roots),
    nameFields: list(o.nameFields),
    objectKey: typeof o.objectKey === 'string' ? o.objectKey.trim() : '',
    maxVisit: max > 0 ? Math.min(2_000_000, Math.max(1000, max)) : 0,
  }
}

export async function readLuaSettings(p: P): Promise<LuaSettings> {
  return normalizeLuaSettings(await readJson(luaSettingsFile(p).read, DEFAULT_LUA_SETTINGS))
}

export async function saveLuaSettings(p: P, raw: unknown): Promise<LuaSettings> {
  const next = normalizeLuaSettings(raw)
  // 现有的读不通（合并冲突）就抛错不写：整份覆盖会丢掉同事填的
  await readLuaSettings(p)
  await writeDocJson(luaSettingsFile(p).write, next)
  // 已经连着的进程下次调 Lua / GameTest 操作时重新下发
  pushed.clear()
  return next
}

/** 下发给 UELink 的那份：脚本根取 Lua 编译设置里的脚本目录（两处共用一个，不另设） */
export async function uelinkLuaConfig(p: P & Pick<UeProject, 'luaBuild'>) {
  const s = await readLuaSettings(p)
  // 脚本目录取自 lua-build.json：它坏了时 p.luaBuild 里没有脚本目录，不能当成「没设」发下去
  await readSharedLuaBuild(p)
  return {
    scriptRoot: p.luaBuild?.scriptDir && p.luaBuild.scriptDir !== 'Content/Script' ? p.luaBuild.scriptDir : '',
    objectKey: s.objectKey,
    classFields: s.classFields,
    roots: s.roots,
    nameFields: s.nameFields,
    ...(s.maxVisit ? { maxVisit: s.maxVisit } : {}),
  }
}

/** 每个 UE 进程下发过的设置（进程号 → 内容）：内容没变不重发 */
const pushed = new Map<number, string>()

/**
 * Lua、GameTest 操作发出去之前确认这个进程拿到了最新的 Lua 设置。UELink 太旧没有 lua.config 时记下、不再试，
 * 只是那个进程用不上设置（纯 Lua 实例照样按元表链自动找）
 */
export async function ensureLuaConfig(
  p: P & Pick<UeProject, 'luaBuild'>,
  card: { pid: number },
  op: string,
  send: (op: string, args: Record<string, unknown>) => Promise<unknown>,
) {
  if (!/^(lua|gt)\./.test(op) || op === 'lua.config') return
  // 设置文件坏了就不下发：UELink 接着用上次存的；这里抛错的话每个 Lua、GameTest 操作都会失败。原因在设置页显示
  const cfg = await uelinkLuaConfig(p).catch((e: Error) => {
    c().log?.warn('UE：Lua 设置读不出来，没下发给 UE', { error: e.message })
    return undefined
  })
  if (!cfg) return
  const text = JSON.stringify(cfg)
  if (pushed.get(card.pid) === text) return
  // 发成功才记下；UE 正忙这类一时的失败下次操作再发（#227 评审）。报「不支持 lua.config」的是旧 UELink，记下不再试
  await send('lua.config', { set: cfg }).then(
    () => pushed.set(card.pid, text),
    (e: Error) => {
      if (/lua\.config/.test(e.message)) pushed.set(card.pid, text)
    },
  )
}
