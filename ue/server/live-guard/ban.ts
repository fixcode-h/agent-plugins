import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { liveCodingBan } from './rules.ts'

/** 项目规则：对话目录和 UE 项目根下的 AGENTS.md / CLAUDE.md（项目知识里写「不用 Live Coding」时 Agent 也会写进这里） */
export async function rulesBan(dirs: string[]): Promise<{ file: string; line: string } | undefined> {
  for (const dir of [...new Set(dirs.filter(Boolean))])
    for (const name of ['AGENTS.md', 'CLAUDE.md']) {
      const file = path.join(dir, name)
      const line = liveCodingBan(await readFile(file, 'utf8').catch(() => ''))
      if (line) return { file, line }
    }
  return undefined
}

/** 钩子（面板对话）和工具（面板外的 Agent）拦下时说的同一句话；怎么编译两边不一样 */
export const banText = (ban: { file: string; line: string }, build: string) =>
  `项目规则不用 Live Coding（${path.basename(ban.file)}：「${ban.line}」）。改了 C++ 按项目的编译方式来${build}；确实要用就先问用户，用户同意后再调`
