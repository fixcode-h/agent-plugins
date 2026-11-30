import { runOp } from '../ops.ts'
import { getProject } from '../registry.ts'
import { luaBuildConfig } from '../lua-build/config.ts'
import { toolLauncher } from '../lua-build/launch.ts'
import type { UeProject } from '../types.ts'
import { c } from '../util.ts'
import { artifactKind } from './gt-artifact-kind.ts'

/**
 * 项目工具跑完（Lua 编译、导表）→ 告诉 UE 里的 GameTest「代码更新了」（GameTest 2.10.0 的 gt.artifacts）。
 * 下次测试的「确保游戏在跑」在 fresh=code（默认）时看到产物比这次 PIE 新就自动重开，Agent 不用每次自己停开 PIE
 * （碰杯测试里「编译 → 停 PIE → 开 PIE」拼了 22 次）。Agent 直接调工具、Lua 页按钮起的都算（面板 onProjectToolRun 通知）。
 */

async function toolName(projectId: string, id: string) {
  const launcher = await toolLauncher()
  const list = await launcher.list(projectId).catch(() => undefined)
  return list?.tools.find((x) => x.id === id)?.name
}

/** 通知 UE（编辑器没开、GameTest 旧版没有这个操作都不算错：没在跑的 PIE 也就不用重开） */
export async function noteArtifacts(project: UeProject, kind: 'lua' | 'tables') {
  try {
    await runOp(
      { project, actor: { kind: 'user' }, target: { instance: 'editor' } },
      'gt.artifacts',
      { kind, atUtc: new Date().toISOString() },
      5000,
    )
  } catch (e) {
    c().log.info('UE：通知 GameTest 产物更新没送到（编辑器没开或 GameTest 旧版）', { error: (e as Error).message })
  }
}

type OnRun = (fn: (e: { projectId: string; id: string; ok: boolean; ms: number }) => void) => () => void

let off: (() => void) | undefined // 模块状态：订阅一次，插件停用时退

/** 插件启用时调：订阅面板的「项目工具跑完」（旧面板没有这个接口时什么都不做） */
export async function watchArtifacts() {
  if (off) return
  const m = (await import('@panel/server/custom-tools/host')) as { onProjectToolRun?: OnRun }
  if (typeof m.onProjectToolRun !== 'function') return
  off = m.onProjectToolRun((e) => {
    if (!e.ok) return
    void (async () => {
      const project = await getProject(e.projectId)
      if (!project) return
      const kind = artifactKind({ id: e.id, name: await toolName(e.projectId, e.id) }, luaBuildConfig(project))
      if (kind) await noteArtifacts(project, kind)
    })().catch((err: Error) => c().log.warn('UE：处理项目工具跑完的通知失败', { error: err.message }))
  })
}

export function stopArtifactsWatch() {
  off?.()
  off = undefined
}
