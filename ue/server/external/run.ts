import type { PluginRun, PluginRunSkip, PluginRunTools } from '../../../sdk/server.ts'
import { UE_SUMMARY } from '../tool-guides.ts'
import { ueTools } from '../tools.ts'
import { withExternal } from './decl.ts'
import { externalProject } from './project.ts'
import { UE_EXTERNAL_HINT } from './text.ts'

/**
 * 面板外的 Agent 来要工具（index.ts 的 tools，run.origin）。不看「只给 UE 角色挂」（那边没有角色）、不记对话的种类、
 * 不收起工具；桥接可以更新的提醒放在 ue_status 的返回里，不占开头那两百多字
 */
export async function externalTools(
  run: PluginRun,
  /** 没装对应 UEKit 扩展的工具不列，和面板对话同一条规则 */
  withExtensions: <T extends { name: string }>(root: string, tools: T[]) => Promise<T[]>,
): Promise<PluginRunTools | PluginRunSkip> {
  const found = await externalProject(run)
  if (!('project' in found)) return found
  const { id, root } = found.project
  return {
    servers: [
      {
        name: 'ue',
        summary: UE_SUMMARY,
        tools: async () => withExternal(await withExtensions(root, ueTools(id, root, run.agentName, { cwd: run.cwd }))),
      },
    ],
    hint: run.resume ? undefined : UE_EXTERNAL_HINT,
  }
}
