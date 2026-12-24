import { readReport } from '../batch/undo.ts'
import { BridgeError } from '../instances.ts'
import { isLevelPath } from '../op-kind.ts'
import { t } from '../util.ts'
import { packageOf } from './targets.ts'

/**
 * asset.undo 的回包怎么算（UELink 2.29）：撤回后还要不要再存一次、是不是早就撤掉了。旧版不带这些字段，读不到就照旧。
 * 单个和批量都在这里认，网页和 ue_undo 拿到的是同一份
 */

type Res = Record<string, unknown>

/** 撤回的结果里面板补的几个字段 */
export interface UndoExtra {
  /** 撤回了，但磁盘上还是撤之前的版本：关掉编辑器又回来了，要再存一次 */
  needSave?: true
  /** 要再存的是哪几个包（一批撤回的合在一起） */
  needSavePackages?: string[]
  /** 编辑器里早就撤掉了（用户按过 Ctrl+Z），这次什么都没做 */
  alreadyUndone?: true
  note?: string
}

/** 用户自己按过 Ctrl+Z 的那一步，UE 按报错回：想要的结果已经有了，不算没撤成 */
export const isAlreadyUndone = (error: unknown) => String(error ?? '').startsWith('这一步已经撤掉了')

export const alreadyUndone = (): UndoExtra & Res => ({ alreadyUndone: true, note: t('编辑器里已经撤掉了') })

/** 这次撤回之后哪些包要再存一次；失败的回包（分成几段的只撤掉一部分）也照样认 */
export function unsavedPackages(args: Res, res: Res): string[] {
  if (res.needSave !== true) return []
  const dirtied = Array.isArray(res.dirtied) ? res.dirtied.map(packageOf) : []
  const path = String(args.path ?? '')
  // 关卡里的 Actor 可能各自存成文件：UE 说了是哪几个包就按它的，不顺手把整张图也签出来存
  const own = path && !(dirtied.length && isLevelPath(path)) ? [packageOf(path)] : []
  return [...new Set([...own, ...dirtied])]
}

/** 没撤完时跟在错误后面的话：已经撤掉的那部分不再存一次，关掉编辑器又回来了 */
export const unsavedNote = (packages: string[]) => {
  const list = packages.slice(0, 10).join('、') + (packages.length > 10 ? ` …（${packages.length}）` : '')
  return t('已经撤掉的部分之前存过盘，磁盘上还是撤之前的版本，要再保存一次：{list}', { list })
}

interface Item {
  path: string
  state: string
  error?: string
}

/** 撤回做完了：有真没撤成的按报错抛，都撤成了（含用户自己撤掉的）补上要再存哪几个 */
export async function undoResult(args: Res, res: Res): Promise<Res & UndoExtra> {
  const b = res.batch as { failed?: number; items?: number; list?: Item[] } | undefined
  const report = b && (await readReport(res.report))
  // 批量的每一步在结果文件里，回包只有汇总；清单也用文件里那份，回包里的会截短
  const steps = b ? (report?.steps ?? []).map((s) => unsavedPackages(s.args ?? {}, s.result ?? {})) : undefined
  const packages = [...new Set(steps ? steps.flat() : unsavedPackages(args, res))]
  const failed = ((report?.batch?.list as Item[] | undefined) ?? b?.list ?? []).filter((x) => x.state === 'failed')
  const bad = failed.filter((x) => !isAlreadyUndone(x.error))
  const already = failed.length - bad.length
  const left = Number(b?.failed ?? 0) - already
  if (left > 0)
    throw new BridgeError(
      [
        t('{n} 项里有 {bad} 项没撤回：', { n: b?.items ?? '?', bad: left }),
        ...bad.slice(0, 5).map((x) => `${x.path}: ${x.error ?? ''}`),
        packages.length && unsavedNote(packages),
      ]
        .filter(Boolean)
        .join('\n'),
    )
  return {
    ...res,
    ...(already && already === b?.items
      ? alreadyUndone()
      : already
        ? { note: t('其中 {n} 项编辑器里已经撤掉了', { n: already }) }
        : {}),
    ...(packages.length && { needSave: true as const, needSavePackages: packages }),
  }
}
