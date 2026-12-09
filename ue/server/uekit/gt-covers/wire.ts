import path from 'node:path'
import type { HookInput, HookOutput } from '../../../../sdk/server.ts'
import { projectForRun } from '../../registry.ts'
import { c } from '../../util.ts'
import { scenarioRoot } from '../gt-disk.ts'
import { findCovers } from './find.ts'
import { COVERS_HOOKS, coversAfterEdit, coversBeforeAsk, coversBeforeEnd, coversBeforeLua } from './hooks.ts'

export { COVERS_HOOKS }

/** 插件参数「改完后问要不要跑 GameTest」：默认不问（用户 2026-12-09），开成 ask 才在收尾前问一次 */
const askOn = () => c().config().gtAskAfterChange === 'ask'

/** 清单 hooks 的 gt-covers-* 交到这里：项目没在 UE 页接入、场景根读不到时不管 */
export async function coversHook(id: string, input: HookInput): Promise<HookOutput | undefined> {
  if (id === 'gt-covers-lua') return coversBeforeLua(input)
  if (id === 'gt-covers-ask') return coversBeforeAsk(input, askOn())
  if (id === 'gt-covers-end') return coversBeforeEnd(input, askOn())
  if (id !== 'gt-covers-edit') return undefined
  return coversAfterEdit(
    input,
    async (inp, files) => {
      const project = await projectForRun(inp.project.id, inp.project.path)
      if (!project) return []
      const root = await scenarioRoot(project.root).catch(() => '')
      if (!root) return []
      const base = inp.project.path || project.root
      // 改动路径可能相对对话目录：先转成绝对路径，再按 UE 项目根比
      return findCovers(
        project.root,
        root,
        files.map((f) => path.resolve(base, f)),
      ).catch(() => [])
    },
    askOn(),
  )
}
