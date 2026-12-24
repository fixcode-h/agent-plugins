import type { UeProject } from '../../types.ts'
import { c } from '../../util.ts'
import { installedIn } from '../catalog.ts'
import { scenarioRoot } from '../gt-disk.ts'
import { findCovers } from './find.ts'
import { touchesGame } from './hooks.ts'
import { notePending, pendingOf, settled } from './state.ts'

/**
 * 「有回归脚本就别手写 Lua 验证」给面板外的 Agent 的那一句（面板对话由钩子 gt-covers-lua 在调用前拦）：
 * 面板外没有改文件的钩子、不知道这个会话改过什么，按版本管理里项目现在打开着的改动算
 */
const LOOK_AGAIN_MS = 5 * 60_000
/** 问版本管理最多让这次调用多等多久；没问完的留给下一次 */
const LOOK_MS = 3000

const looked = new Map<string, { at: number; run: Promise<void> }>() // 模块状态：会话 → 上次查的时间，丢了多查一次

async function look(ownerId: string, project: UeProject) {
  if (!(await installedIn(project.root, 'GameTest'))) return
  const { pendingChanges } = await import('@panel/server/vcs/pending')
  const files = (await pendingChanges(project.root)).groups.flatMap((g) => g.files.map((f) => f.path))
  const hits = await findCovers(project.root, await scenarioRoot(project.root), files)
  // 按标签猜的不算：猜错了每次都拿一份不相干的脚本来说（用户 2026-12-09）
  notePending(
    ownerId,
    project.id,
    hits.filter((h) => h.by === 'covers'),
  )
}

function lookOnce(ownerId: string, project: UeProject): Promise<void> {
  const last = looked.get(ownerId)
  if (last && Date.now() - last.at < LOOK_AGAIN_MS) return last.run
  const run = look(ownerId, project).catch((e: Error) =>
    c().log.warn('UE：查改动有没有回归脚本失败', { error: e.message }),
  )
  looked.delete(ownerId)
  looked.set(ownerId, { at: Date.now(), run })
  if (looked.size > 200) looked.delete(looked.keys().next().value!)
  return run
}

/** 该说时返回那一句，一个会话一次；args 是 ue_lua 这次的参数 */
export async function coversLuaNote(ownerId: string, project: UeProject, args: Record<string, unknown>) {
  if (!touchesGame(args)) return undefined
  if (!pendingOf(ownerId)) {
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<void>((r) => (timer = setTimeout(r, LOOK_MS)))
    await Promise.race([lookOnce(ownerId, project), late]).finally(() => clearTimeout(timer))
  }
  const p = pendingOf(ownerId)
  if (!p || p.luaReminded || settled(ownerId)) return undefined
  p.luaReminded = true
  const list = [...p.scenarios.values()].slice(0, 3).map((h) => h.scenario)
  return (
    `改过的代码有 GameTest 回归脚本覆盖：${list.join('、')}。在游戏里验证功能用这份脚本（用户要求时才跑），` +
    '不要用 ue_lua 调业务接口、看返回值就当验证通过；只是排查某个值照常用。这句只说一次'
  )
}
