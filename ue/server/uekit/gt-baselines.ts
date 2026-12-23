import { appendFile, copyFile, mkdir, readdir, readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { t } from '../util.ts'
import { insideProject } from './gt-paths.ts'

/**
 * 比图基线（GameTest 2.13.0 `shot.match`）的面板侧操作：基线是本机 `Saved/GameTest/baselines/` 下的 PNG，
 * 不进版本管理、不经 UE——面板和 UE 在同一台机器上，直接读写文件。
 * - log：读基线旁边的 `<基线>.log.jsonl`（每次比的结果，最近 30 次），比图检查器「最近几次差异」用；
 *   同时列出同名基线的其它分辨率 / 语言版本
 * - accept：把某次运行截的图（`current`）复制成基线，「设为基线」「接受为新基线」用；记一条 accepted 进日志
 */
type Body = Record<string, unknown>

export interface BaselineLogEntry {
  at: string
  ok?: boolean
  created?: boolean
  accepted?: boolean
  ratio?: number
  current?: string
  diff?: string
}

const MAX_LOG = 30

/** 基线必须是 baselines 目录下的 png：防止「接受」把任意文件写到项目里别的地方 */
function baselineFile(root: string, rel: string) {
  const norm = rel.replace(/\\/g, '/')
  if (!/\/baselines\//.test('/' + norm) || !/\.png$/i.test(norm)) throw new Error(t('不是比图基线：{p}', { p: rel }))
  return insideProject(root, norm)
}

const logFileOf = (abs: string) => abs.replace(/\.png$/i, '.log.jsonl')

async function readLog(abs: string): Promise<BaselineLogEntry[]> {
  const text = await readFile(logFileOf(abs), 'utf8').catch(() => '')
  const out: BaselineLogEntry[] = []
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue
    try {
      const v = JSON.parse(line) as BaselineLogEntry
      if (v && typeof v.at === 'string') out.push(v)
    } catch {
      // 写到一半的行跳过
    }
  }
  return out.slice(-MAX_LOG).reverse()
}

/** 同名基线的其它版本：`<名字>@<宽>x<高>@<语言>.png` */
async function variantsOf(abs: string, root: string) {
  const base = path.basename(abs)
  const name = base.split('@')[0]
  const files = await readdir(path.dirname(abs)).catch(() => [] as string[])
  const out: { file: string; size: string; lang: string; mtime: string }[] = []
  for (const f of files) {
    const m = /^(.+)@(\d+x\d+)@([^@]+)\.png$/i.exec(f)
    if (!m || m[1] !== name) continue
    const full = path.join(path.dirname(abs), f)
    const st = await stat(full).catch(() => undefined)
    if (!st) continue
    out.push({
      file: path.relative(root, full).replace(/\\/g, '/'),
      size: m[2],
      lang: m[3],
      mtime: st.mtime.toISOString(),
    })
  }
  return out
}

export async function baselineAction(root: string, b: Body) {
  const action = String(b.action ?? 'log')
  const abs = baselineFile(root, String(b.baseline ?? ''))
  if (action === 'log') {
    const st = await stat(abs).catch(() => undefined)
    return {
      exists: !!st,
      mtime: st?.mtime.toISOString(),
      log: await readLog(abs),
      variants: await variantsOf(abs, root),
    }
  }
  if (action === 'accept') {
    const fromRel = String(b.from ?? '').replace(/\\/g, '/')
    if (!/\.png$/i.test(fromRel)) throw new Error(t('只能把运行截的 PNG 设为基线：{p}', { p: fromRel }))
    const from = insideProject(root, fromRel)
    if (!(await stat(from).catch(() => undefined))) throw new Error(t('这次的截图已经不在了：{p}', { p: fromRel }))
    await mkdir(path.dirname(abs), { recursive: true })
    await copyFile(from, abs) // doc-write-ok: 基线在 Saved
    const entry: BaselineLogEntry = { at: new Date().toISOString(), ok: true, accepted: true, current: fromRel }
    await appendFile(logFileOf(abs), JSON.stringify(entry) + '\n') // doc-write-ok: 同上
    return { ok: true, baseline: path.relative(root, abs).replace(/\\/g, '/') }
  }
  throw new Error(t('不认识的基线操作：{a}', { a: action }))
}
