import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { lineDiffText } from '@panel/shared/review/semantic'
import { BridgeError } from '../instances.ts'
import { t } from '../util.ts'
import { scenarioRoot } from './gt-disk.ts'
import { insideProject, within } from './gt-paths.ts'

/**
 * GameTest 2.15.0 的脚本快照（报告的 snapshot，dir 是快照目录）：开跑那一刻的场景、被 call 的子脚本、_settings.json 拷在 run 目录的 scenario/ 下。
 * 场景常在版本管理外，没有历史版本；这里让页面和评审看「这次跑的是哪一版、之后改了什么」：
 * list 对每个文件算现在的 sha1 和快照比（same / changed / missing），diff 给一个文件「快照 → 现在」的逐行差异。
 * 只读：只认 Saved/ 下 run 目录里的 scenario/，现在的文件按场景根找。
 */

export interface SnapshotFile {
  path: string
  sha1: string
  bytes?: number
}

const sha1 = (buf: Buffer) => createHash('sha1').update(buf).digest('hex')

/** 快照目录（报告 snapshot.dir，相对项目根）：只认 Saved 里的 */
function snapshotDir(root: string, dir: string) {
  const abs = insideProject(root, dir)
  if (!within(path.join(root, 'Saved'), abs))
    throw new BridgeError(t('只能读 Saved 里的 GameTest 运行目录：{p}', { p: dir }))
  return abs
}

/** 快照里的相对路径不许跳出目录 */
function inDir(dir: string, rel: string) {
  const abs = path.resolve(dir, rel)
  if (!within(dir, abs)) throw new BridgeError(t('快照里的路径不对：{p}', { p: rel }))
  return abs
}

async function currentState(gtRoot: string, f: SnapshotFile) {
  const now = await readFile(inDir(gtRoot, f.path)).catch(() => undefined)
  if (!now) return 'missing' as const
  return sha1(now) === f.sha1.toLowerCase() ? ('same' as const) : ('changed' as const)
}

/** 页面「这次跑的脚本」：每个文件现在和快照比的结果 */
export async function snapshotList(root: string, b: { dir?: unknown; files?: unknown }) {
  const files = (Array.isArray(b.files) ? b.files : []).filter(
    (x): x is SnapshotFile => !!x && typeof x.path === 'string' && typeof x.sha1 === 'string',
  )
  // dir 只用来校验快照确实在 Saved 里（不读快照也能比：sha1 在报告里）
  snapshotDir(root, String(b.dir ?? ''))
  const gtRoot = await scenarioRoot(root)
  return { files: await Promise.all(files.map(async (f) => ({ path: f.path, state: await currentState(gtRoot, f) }))) }
}

/** 一个文件「快照 → 现在」的差异（unified 的样子，没变时为空） */
export async function snapshotDiff(root: string, b: { dir?: unknown; path?: unknown }) {
  const rel = String(b.path ?? '')
  if (!rel) throw new BridgeError(t('要写快照里的文件路径'))
  const dir = snapshotDir(root, String(b.dir ?? ''))
  const before = await readFile(inDir(dir, rel), 'utf8').catch(() => {
    throw new BridgeError(t('快照里没有这个文件：{p}（run 目录可能被清理了）', { p: rel }))
  })
  const now = await readFile(inDir(await scenarioRoot(root), rel), 'utf8').catch(() => undefined)
  const body = lineDiffText(before, now ?? '')
  return {
    path: rel,
    missing: now === undefined,
    // UnifiedDiff 认 unified diff：补上文件头，「@@ 省掉 N 行 @@」原样当分段
    diff: body ? `--- a/${rel}\n+++ b/${rel}\n${body}` : '',
  }
}

/** POST ext/gt/snapshot：action=list / diff */
export function snapshotAction(root: string, b: Record<string, unknown>) {
  if (b.action === 'diff') return snapshotDiff(root, b)
  return snapshotList(root, b)
}
