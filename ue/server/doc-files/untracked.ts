import { AsyncLocalStorage } from 'node:async_hooks'
import path from 'node:path'
import { t } from '../util.ts'

/**
 * 磁盘上改好了、只是没记进 P4 变更列表的（连不上、登录过期、文件被别人独占……）。不说的话要到提交时才发现库里还是旧的。
 * 写、改名、删文档根文件的地方有几十处，不让每处自己把原因一层层传回去：谁办的事（网页的一次请求、Agent 的一次工具调用）
 * 就在哪里用 withUntracked 套一层，这期间记下的原因一起带回去。没套的（启动时迁移、后台作业）只写日志
 */
const scope = new AsyncLocalStorage<Map<string, Set<string>>>()

/** 记一笔：同一个原因的几个文件合成一条 */
export function noteUntracked(file: string, why: string) {
  const seen = scope.getStore()
  if (seen) seen.set(why, (seen.get(why) ?? new Set()).add(path.basename(file)))
}

/** 一条里最多点几个文件名：改名文件夹会连着改几十个 */
const NAMES = 3

const line = (why: string, files: Set<string>) => {
  const names = [...files].slice(0, NAMES).join('、')
  return `${files.size > NAMES ? t('{a} 等 {n} 个', { a: names, n: files.size }) : names}：${why}`
}

/** 跑 run，顺带交回这期间没记进 P4 的说明（给用户、Agent 看的一句；都记上了是空串） */
export async function withUntracked<T>(run: () => Promise<T>): Promise<{ result: T; untracked: string }> {
  const seen = new Map<string, Set<string>>()
  const result = await scope.run(seen, run)
  const why = [...seen].map(([w, files]) => line(w, files)).join('\n')
  return {
    result,
    untracked: why && t('磁盘上已经改好，但 P4 里没记上，要自己在 P4V 里处理：{why}', { why }),
  }
}
