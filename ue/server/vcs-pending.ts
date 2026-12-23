import type { PendingChanges } from '@panel/server/vcs/pending'
import { packageOfRel } from './asset-diff/changeset.ts'
import type { UeProject } from './types.ts'

/**
 * 资源页左栏「版本管理」的数据（效果图 designs/UE资源页版本管理改动-效果图）：面板的 pendingChanges 取这个项目目录下
 * 没提交的改动（P4 按变更列表、Git 按已暂存 / 未暂存 / 未跟踪），这里只留资源（.uasset / .umap，用户 2026-12-07：只列资源），
 * 路径换成相对项目根、补上包路径和「库里那一版」的版本号，
 * 网页拿包路径打开资源、拿 base 去比「库里 → 磁盘上」。取数不 sync、不 fetch，每次现问
 */
export interface VcsPendingFile {
  /** 相对项目根，斜杠统一成 / */
  rel: string
  /** 包路径 */
  pkg: string
  action: string
  add?: number
  del?: number
  behind?: boolean
  have?: number
  head?: number
  /** P4：同步过别人的新版本、还没 resolve，提交前要先处理（面板 0.29 的 12-24 版起才给，旧面板没有这一项） */
  unresolved?: boolean
  others?: string[]
  binary?: boolean
  depot?: string
}

export interface VcsPendingView {
  vcs: PendingChanges['vcs']
  label?: string
  /** 比「库里那一版」用的版本号：P4 #have、Git HEAD；没有版本管理时为空 */
  base?: string
  groups: { id: string; kind: string; desc?: string; shelved?: boolean; files: VcsPendingFile[] }[]
  truncated?: number
  note?: string
}

const BASE: Record<string, string> = { p4: '#have', git: 'HEAD' }

/** 面板的结果 → 网页用的形状（纯函数，单测用） */
export function viewOf(r: PendingChanges, projectRoot: string): VcsPendingView {
  const root = projectRoot.replace(/\\/g, '/').replace(/\/+$/, '')
  const lower = root.toLowerCase() + '/'
  const groups = r.groups
    .map((g) => ({
      id: g.id,
      kind: g.kind,
      ...(g.desc && { desc: g.desc }),
      ...(g.shelved && { shelved: true }),
      files: g.files
        // P4 工作区、Git 仓库都可能比项目大：只留项目目录下的（Windows 上盘符大小写可能不一样）
        .filter((f) => f.path.toLowerCase().startsWith(lower))
        .map((f): VcsPendingFile => {
          const { path: abs, ...rest } = f
          const rel = abs.slice(lower.length)
          return { rel, pkg: packageOfRel(rel), ...rest }
        })
        // 代码、配置这些不是资源的文件不列：资源页只管资源
        .filter((f) => f.pkg),
    }))
    .filter((g) => g.files.length)
  return {
    vcs: r.vcs,
    ...(r.label && { label: r.label }),
    ...(BASE[r.vcs] && { base: BASE[r.vcs] }),
    groups,
    ...(r.truncated && { truncated: r.truncated }),
    ...(r.note && { note: r.note }),
  }
}

export async function vcsPending(project: UeProject): Promise<VcsPendingView> {
  const { pendingChanges } = await import('@panel/server/vcs/pending')
  return viewOf(await pendingChanges(project.root), project.root)
}
