import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { c, keyedQueue, t, writeText } from '../util.ts'
import { maybeDropped, reviveDocPath } from './move.ts'
import { noteUntracked } from './untracked.ts'

/**
 * 写项目文档根（AgentPanel/UE、GameTest、AssetForge）里团队共用的文件，只走这里：原子写，在 P4 工作区里先签出、
 * 新文件写完 p4 add，规则在面板的统一写入口（server/project-data 的 writeTracked，表格插件、面板自己写文件用的是同一份）。
 * 以前每个存盘点各自 writeFile：没签出的文件是只读的，用户在页面上点保存只报 EACCES，新建的脚本也不进变更列表。
 * 只给本机用的（插件数据目录、Saved）不走这里，用 util.ts 的 writeJson / writeText。scripts/check-doc-write.mjs 会拦绕过的写法
 */

// 不在面板里跑（单测直接 node --test、冒烟测试没给替身）时没有 @panel：退回普通的原子写
const panel = () => import('@panel/server/project-data/index').catch(() => undefined)

/** 设置选「只在本机」时 gm.json 这几份放在插件数据目录：不归版本管理，不去问 P4 */
function localOnly(abs: string) {
  let dir = ''
  try {
    dir = c().dataDir
  } catch {
    return false // 没激活（单测、独立脚本）：没有数据目录可比
  }
  const rel = dir ? path.relative(dir, abs) : '..'
  return !rel.startsWith('..') && !path.isAbsolute(rel)
}

/** 存不进去时说清是哪个文件、怎么办：只写 EPERM 的话用户不知道要去签出 */
const DENIED = new Set(['EACCES', 'EPERM', 'EROFS', 'EBUSY'])

const queue = keyedQueue()

export function writeDocFile(file: string, text: string): Promise<void> {
  const abs = path.resolve(file)
  // 同一个文件按先后写：签出要问 P4 服务器，两次保存挨得近时后一次可能先写完，再被前一次的旧内容盖掉
  return queue(abs, async () => {
    const write = localOnly(abs) ? undefined : (await panel())?.writeTracked
    const check = !!write && maybeDropped(abs)
    // 内容没变就不写：写就要签出，变更列表里会多出没改动的文件（只改了对象列表时，gm.json 是原样再存一遍）
    if (!check && (await readFile(abs, 'utf8').catch(() => undefined)) === text) return
    try {
      // 写进去了、只是没记进 P4 的：原因交给办这件事的那次请求、工具调用（日志由面板写）
      const why = await (write ?? writeText)(abs, text)
      if (why) noteUntracked(abs, why)
      // 刚删掉（还没提交）又建同名的：统一写入口看它已经打开着就不动了，不改过来提交时会把新内容当成删除交上去
      if (check) await reviveDocPath(abs)
    } catch (e) {
      const { code, message } = e as NodeJS.ErrnoException
      if (!code || !DENIED.has(code)) throw e
      throw new Error(
        t('存不了 {file}：文件是只读的，或者正被别的程序占用。用 Perforce 的先在 P4V 里签出它再存（{why}）', {
          file: abs,
          why: message,
        }),
        { cause: e },
      )
    }
  })
}

export const writeDocJson = (file: string, data: unknown) => writeDocFile(file, JSON.stringify(data, null, 2) + '\n')

const editing = keyedQueue()
/**
 * 读出来改一处再写回的（收藏、片段、Lua GM 关联、条目规则……）按文件排队：写之前要等 P4 签出，
 * 不排的话连点两下时后一次读到的还是改之前的内容，写回去就把前一次的改动丢了。
 * 和 writeDocFile 的队是两条：在这里面照常调它，不会自己等自己
 */
export const editingDoc = <T>(file: string, fn: () => Promise<T>) => editing(path.resolve(file), fn)
