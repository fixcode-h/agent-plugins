import path from 'node:path'

/** 一条 p4 命令最多带多少个文件：Windows 的命令行最长 32K 字符，删一张世界分区的图要连它的几百上千个 Actor 文件一起签出 */
const CHUNK = 100
const chunks = (files: string[]) =>
  Array.from({ length: Math.ceil(files.length / CHUNK) }, (_, i) => files.slice(i * CHUNK, (i + 1) * CHUNK))

/**
 * 保存 UE 资源前后的 P4 签出：规则在面板（开放模块 server/vcs/p4-plan，Agent 改文件的钩子、表格保存用同一份，面板 ADR 0073）。
 * 在库里、还没打开的保存前 edit 进 default（不论只不只读）；库里没有的、库里已删除的保存后 add；已在某个 pending 里的留在原处；
 * 没法合并的资源本地落后时列进 stale，由调用方先问用户。面板模块用到时才加载：gameFileOf 的单测不用拉起面板
 */
export async function p4SavePlan(root: string, files: string[]) {
  const [{ p4WritePlan }, { p4Runner }] = await Promise.all([
    import('@panel/server/vcs/p4-plan'),
    import('@panel/server/p4-split'),
  ])
  const run = p4Runner(root)
  const all = await p4WritePlan(run, files.slice(0, CHUNK))
  for (const part of chunks(files.slice(CHUNK))) {
    if (all.error) break
    const one = await p4WritePlan(run, part)
    for (const k of ['edit', 'add', 'opened', 'stale'] as const) (all[k] as unknown[]).push(...one[k])
    all.error = one.error
  }
  return all
}

/** 保存前签出：返回出错原因（没有就是成功）。有一批没签出就把这次签出的都退回去（内容改过的留着），变更列表里不留没改动的 */
export async function p4EditFiles(root: string, files: string[]) {
  const [{ p4Open }, { p4Runner }] = await Promise.all([
    import('@panel/server/vcs/p4-plan'),
    import('@panel/server/p4-split'),
  ])
  for (const part of chunks(files)) {
    const bad = await p4Open(p4Runner(root), 'edit', part)
    if (!bad) continue
    await p4RevertUnchanged(root, files).catch(() => undefined)
    return bad
  }
  return undefined
}

/** 本地版本落后于 P4 最新版的资源 */
export interface P4Stale {
  file: string
  have: number
  head: number
}

/** /Game/UI/WBP_Bag → <项目>/Content/UI/WBP_Bag.uasset（关卡是 .umap）；插件、引擎里的包不管 */
export function gameFileOf(root: string, pkg: string, exists: (f: string) => boolean) {
  if (!pkg.startsWith('/Game/')) return undefined
  const base = path.join(root, 'Content', ...pkg.slice('/Game/'.length).split('.')[0].split('/'))
  return ['.uasset', '.umap'].map((x) => base + x).find(exists)
}

const tools = async (root: string) => {
  const [plan, { p4Runner }, { p4Esc }] = await Promise.all([
    import('@panel/server/vcs/p4-plan'),
    import('@panel/server/p4-split'),
    import('@panel/server/vcs/p4-path'),
  ])
  return { ...plan, p4Esc, run: p4Runner(root) }
}

/**
 * 写完盘之后在 P4 里跟着登记（都进默认变更列表，不提交；没办成的返回 p4 的原话，成了是空串）。
 * 成没成按 p4 说的话判断，不看退出码：以前用退出码，删掉一个已经签出的资源时 p4 没记成删除、退出码却是 0，
 * 面板报成功，提交变更列表时才发现对不上（体检 M6）
 */
export async function p4AddFiles(root: string, files: string[]): Promise<string> {
  if (!files.length) return ''
  const { p4Open, run } = await tools(root)
  const bad: string[] = []
  for (const part of chunks(files)) bad.push((await p4Open(run, 'add', part)) ?? '')
  return [...new Set(bad.filter(Boolean))].join('；')
}

/** 磁盘上已经删掉的：打开着的先取消记录再标删除，刚 add 的只取消 */
export async function p4Forget(root: string, files: string[]): Promise<string> {
  if (!files.length) return ''
  const [{ run }, { forgetTracked }] = await Promise.all([tools(root), import('@panel/server/vcs/tracked-files')])
  return forgetTracked(run, files)
}

/** 磁盘上已经改好名的：记成移动，历史接得上 */
export async function p4Moved(root: string, moves: { from: string; to: string }[]): Promise<string> {
  if (!moves.length) return ''
  const [{ run }, { recordOnDisk }] = await Promise.all([tools(root), import('@panel/server/vcs/tracked-files')])
  const r = await recordOnDisk(
    run,
    [],
    moves.map((m) => ({ ...m, dir: false })),
  )
  return r.many ? `一次改名的文件太多（${r.many} 个），没有登记` : r.error
}

/** 签出了、内容却没变的退回去：不在变更列表里留一串没改动的文件 */
export async function p4RevertUnchanged(root: string, files: string[]) {
  if (!files.length) return
  const { run, p4Esc } = await tools(root)
  for (const part of chunks(files)) await run(['revert', '-a', ...part.map(p4Esc)])
}
