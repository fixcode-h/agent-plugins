import { t } from '../../host.ts'

/**
 * 运行设置里的 codeDirs / sourceDirs（GameTest 2.15.0）：表单里一行一个目录（逗号也行），存成数组。
 * 规则和 GameTest 的 GameTestCodeFreshness::ParseConfig 一致（相对项目根、不带 ..、不写盘符、最多 8 个），
 * 在面板先拦一遍，免得存进去了下次开跑才报配置错
 */
export const CODE_DIRS_MAX = 8

export const dirsText = (v: unknown) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string').join('\n') : '')

export function parseDirs(text: string, field: string): { dirs?: string[]; error?: string } {
  const dirs = text
    .split(/[\n,]/)
    .map((x) => x.trim().replace(/\\/g, '/'))
    .filter(Boolean)
  if (dirs.length > CODE_DIRS_MAX) return { error: t('{f} 最多写 {n} 个目录', { f: field, n: CODE_DIRS_MAX }) }
  const bad = dirs.find((d) => d.includes('..') || d.startsWith('/') || d.includes(':'))
  if (bad) return { error: t('{f} 要写相对项目根的目录（不带 ..、不写盘符）：{d}', { f: field, d: bad }) }
  return { dirs }
}

/** 两项一起校验：写了源码目录就要写产物目录（源码新不新是和产物比的） */
export function parseCodeDirs(code: string, source: string) {
  const c = parseDirs(code, t('Lua 产物目录'))
  const s = parseDirs(source, t('Lua 源码目录'))
  const error = c.error ?? s.error
  if (error) return { error }
  if (s.dirs?.length && !c.dirs?.length) return { error: t('写了 Lua 源码目录就要写产物目录：源码新不新是和产物比的') }
  return {
    config: {
      ...(c.dirs?.length ? { codeDirs: c.dirs } : {}),
      ...(s.dirs?.length ? { sourceDirs: s.dirs } : {}),
    },
  }
}
