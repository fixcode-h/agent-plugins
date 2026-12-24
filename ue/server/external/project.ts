import { readdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import type { PluginRun, PluginRunSkip } from '../../../sdk/server.ts'
import { findUproject } from '../engine-locate.ts'
import { listProjects } from '../registry.ts'
import type { UeProject } from '../types.ts'
import { c, t } from '../util.ts'

/**
 * 面板外的 Agent 在哪个 UE 项目里（面板 ADR 0114）。它只知道自己的当前目录：认不准时说清楚为什么、怎么办，
 * 不悄悄挑一个——选错了改的是另一个项目。面板对话有自己的项目，走 registry.ts 的 projectForRun，不经过这里
 */
export async function externalProject(run: PluginRun): Promise<{ project: UeProject } | PluginRunSkip> {
  const all = await listProjects()
  // 面板认出来的项目（按 Agent 传的 project，或按目录）：项目开没开 UE 面板已经查过
  const known = all.find((p) => p.id === run.projectId)
  if (known) return { project: known }
  // 面板里没有、UE 自己的项目表里有的（UE 工程在面板项目的子目录里、面板项目建在别处）
  const near = run.pickRoot?.(all) ?? { none: true as const }
  if ('hit' in near) {
    if (await c().projects.enabled(near.hit.id)) return { project: near.hit }
    return {
      skip: t('项目「{name}」没有打开 UE 插件：请用户到面板的项目设置「能力」里打开', { name: near.hit.name }),
      list: true,
    }
  }
  if ('many' in near) {
    const names = near.many.map((p) => p.name).join(t('、'))
    return {
      skip: run.project
        ? t('没有叫「{want}」的 UE 项目。接入的有：{names}。调用时带 project=项目名。', { want: run.project, names })
        : t('这个目录下面有 {n} 个接入的 UE 项目：{names}。调用时带 project=项目名。', { n: near.many.length, names }),
      list: true,
    }
  }
  if (run.cwd && (await inUeProject(run.cwd)))
    return { skip: t('这是 UE 项目，但还没接入：请用户在面板的 UE 页接入后再调。'), list: true }
  return { skip: t('这个目录不是 UE 项目') }
}

/** 当前目录往上哪一级有 .uproject，或者正下面一层有 */
async function inUeProject(cwd: string): Promise<boolean> {
  const here = path.resolve(cwd)
  // 用户目录下面什么都有：在那里开会话说明不了是哪个项目（和面板认项目同一条规则）
  if (here !== path.resolve(homedir()) && (await findUproject(here))) return true
  for (let dir = here; ; dir = path.dirname(dir)) {
    const names = await readdir(dir).catch(() => [] as string[])
    if (names.some((n) => n.toLowerCase().endsWith('.uproject'))) return true
    if (dir === path.dirname(dir)) return false
  }
}
