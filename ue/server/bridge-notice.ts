import { bridgeVersionIn, olderVersion } from './instances.ts'
import { availableVersion } from './uelink.ts'
import { t } from './util.ts'

/**
 * 提醒用户桥接可以更新（面板插件框架改进 C1 的 notices）：只提醒、不拦，
 * 旧桥接上用不到新操作的功能照常能用，用到时 rpc 会说清楚要更新（instances.ts 的 oldBridgeError）。
 * 面板对话开头给用户看一次；面板外没有这个位置，放进 ue_status 的返回里
 */
export async function bridgeNotice(root: string): Promise<string | undefined> {
  const [installed, bundled] = await Promise.all([bridgeVersionIn(root), availableVersion()])
  if (!installed || installed === '?' || !bundled || !olderVersion(installed, bundled)) return undefined
  return t(
    '项目里的 UE 桥接是 {old}，UELink 已经有 {new}：新功能要更新后才能用。到 UE 页「UE 插件」更新，再重新编译。',
    {
      old: installed,
      new: bundled,
    },
  )
}
