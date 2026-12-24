import { mkdir, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { BridgeError, rpc, type Card } from './instances.ts'
import { isOldBridge, withDirtyDiff } from './safety/old-bridge.ts'
import { t } from './util.ts'

/**
 * ue_python 的安全网（不改 UELink，只在面板这边包一层）：
 * - 用户代码放进 unreal.ScopedEditorTransaction 里执行，事务标题带「AgentPanel <id>」，
 *   和 UELink 自己的事务同一个格式，所以 ue_undo 能用 asset.undo 按 id 整次撤回（之后编辑器里又有别的修改时 UELink 会拒绝）；
 * - 执行前后比对没保存的包，多出来的就是这次脚本改的，记进操作记录和对话的占用
 *   （UELink 2.29 的 python.run 自己比，看得到用户没记过账的包；旧版由面板前后各查一次，safety/old-bridge.ts）。
 * 代码另存一个文件再 exec，脚本里的行号和报错位置跟 Agent 写的一致
 */

/** 和 UELink FTx 的 id 一样：8 位小写十六进制 */
export function pythonTxId() {
  return Math.floor(Math.random() * 0x100000000)
    .toString(16)
    .padStart(8, '0')
}

/** 包一层事务的入口脚本：codeFile 是 Agent 的代码文件，路径一律正斜杠 */
export function pythonWrapper(codeFile: string, txId: string) {
  const file = JSON.stringify(codeFile.replaceAll('\\', '/'))
  return [
    'import unreal',
    `with open(${file}, encoding="utf-8") as _ap_f:`,
    '    _ap_src = _ap_f.read()',
    `with unreal.ScopedEditorTransaction("AgentPanel ${txId}: python"):`,
    `    exec(compile(_ap_src, ${file}, "exec"), {"__name__": "__main__", "__file__": ${file}})`,
    '',
  ].join('\n')
}

/**
 * 在编辑器里执行 Python：代码写成临时文件，用控制台的 py 命令执行（项目要启用引擎自带的 Python Editor Script Plugin），
 * 输出是执行期间的日志（print 进 LogPython）。不给桥接加 Python 模块依赖：没启用这个插件的项目照样能编译桥接。
 */
export async function runPython(card: Card, root: string, code: string, timeoutMs: number) {
  if (!code.trim()) throw new BridgeError(t('没有给 Python 代码'))
  const dir = path.join(root, 'Saved', 'AgentPanel', 'py')
  await mkdir(dir, { recursive: true })
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
  const codeFile = path.join(dir, `code-${stamp}.py`)
  const file = path.join(dir, `run-${stamp}.py`)
  const tx = pythonTxId()
  await writeFile(codeFile, code, 'utf8')
  await writeFile(file, pythonWrapper(codeFile, tx), 'utf8')
  // 控制台命令里路径用正斜杠：反斜杠加引号在 UE 的命令行解析里会被当成转义
  const script = file.replaceAll('\\', '/')
  const write = { write: true }
  const old = isOldBridge(card)
  try {
    const { res, dirtied } = old
      ? await withDirtyDiff(card, () => rpc(card, 'console', { command: `py "${script}"` }, timeoutMs, write))
      : { res: await rpc(card, 'python.run', { file: script }, timeoutMs, write), dirtied: [] }
    const output = (res.output as string[]) ?? []
    if (output.some((l) => /command not recognized|unknown command/i.test(l) && /\bpy\b/i.test(l)))
      throw new BridgeError(
        t('编辑器不认识 py 命令：项目没有启用 Python Editor Script Plugin（编辑 → 插件里打开后重启编辑器）'),
      )
    const changed = old ? dirtied : ((res.dirtied as string[]) ?? [])
    // 只有真改了包才给事务 id：什么都没改时引擎不留这次事务，ue_undo 也没得撤
    return {
      output,
      ...(changed.length && { tx, changed }),
      // 脚本自己报错（UELink 2.29 起分得出来）：前几句可能已经改了东西，照样记下改动和撤回，再告诉 Agent 失败了
      ...(res.failed === true && { failed: true }),
    } as Record<string, unknown>
  } finally {
    // 超时时 UE 可能还没轮到执行：脚本没了它就执行不成，免得过一会儿突然改东西
    await rm(file, { force: true })
    await rm(codeFile, { force: true })
  }
}
