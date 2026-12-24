import { readFile } from 'node:fs/promises'
import path from 'node:path'
import type { HookInput, HookOutput } from '../../../sdk/server.ts'
import { readHistory } from '../history.ts'
import { liveCards, rpc } from '../instances.ts'
import { projectForRun } from '../registry.ts'
import { ownedPackages } from '../safety/owners.ts'
import type { UeProject } from '../types.ts'
import { changesText, isLiveCodingCall, liveCodingBan, openChanges, unsavedText } from './rules.ts'

/**
 * 清单 hooks 的 livecoding-guard、live-change-end（面板 ADR 0093 第三期「现场改动进账」）：
 * Bug 复盘里 Agent 两次在项目明说不用 Live Coding 时触发了它，验证时改的运行时值也没撤回就收尾了。
 * 运行时改动本来就记在 ue_undo 的操作记录里，这里只在结束前对一次账，不另记一份
 */
export const LIVE_GUARD_HOOKS = ['livecoding-guard', 'live-change-end']

/** 项目规则：对话目录和 UE 项目根下的 AGENTS.md / CLAUDE.md（项目知识里写「不用 Live Coding」时 Agent 也会写进这里） */
async function rulesBan(dirs: string[]): Promise<{ file: string; line: string } | undefined> {
  for (const dir of [...new Set(dirs.filter(Boolean))])
    for (const name of ['AGENTS.md', 'CLAUDE.md']) {
      const file = path.join(dir, name)
      const line = liveCodingBan(await readFile(file, 'utf8').catch(() => ''))
      if (line) return { file, line }
    }
  return undefined
}

/** 这个对话改过、编辑器里现在还没保存的资源。问不到（UE 忙、关了）就不提醒，不拿旧记录乱说 */
async function stillUnsaved(project: UeProject, taskId: string): Promise<string[]> {
  const mine = ownedPackages(project, taskId)
  if (!mine.length) return []
  const card = (await liveCards(project.root)).find((x) => x.kind === 'editor' || x.kind === 'background')
  if (!card) return []
  const d = (await rpc(card, 'asset.dirty', {}, 5000).catch(() => ({}))) as { items?: { package: string }[] }
  const dirty = new Set((d.items ?? []).map((i) => i.package))
  return mine.filter((x) => dirty.has(x))
}

/** 每个对话只提醒一次收尾对账（模块状态：会话，跟着面板进程一起没） */
const reminded = new Set<string>()

export async function liveGuardHook(id: string, input: HookInput): Promise<HookOutput | undefined> {
  if (id === 'livecoding-guard') {
    const tool = input.tool
    if (!tool || !isLiveCodingCall(tool.name, tool.input ?? {})) return undefined
    const project = await projectForRun(input.project.id, input.project.path)
    const ban = await rulesBan([input.project.path, project?.root ?? ''])
    if (!ban) return undefined
    return {
      deny: true,
      reason: `项目规则不用 Live Coding（${path.basename(ban.file)}：「${ban.line}」）。改了 C++ 按项目的编译方式来（ue_build，或关编辑器后编译）；确实要用就先问用户，用户同意后再调`,
    }
  }
  if (id !== 'live-change-end' || reminded.has(input.task.id)) return undefined
  const project = await projectForRun(input.project.id, input.project.path)
  if (!project) return undefined
  const open = openChanges(await readHistory(project.id), input.task.id)
  const unsaved = await stillUnsaved(project, input.task.id)
  const reason = [open.length && changesText(open), unsaved.length && unsavedText(unsaved)].filter(Boolean).join('\n\n')
  if (!reason) return undefined
  reminded.add(input.task.id)
  return { block: true, reason }
}
