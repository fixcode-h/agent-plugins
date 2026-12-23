import { useEffect } from 'react'
import { useReconnect } from '../../../../../sdk/reconnect.ts'
import type { LuaFnStore } from '../../../../shared/gt-script/luafn/schema.ts'
import { pget, ppost, useLoad } from '../../../api.ts'
import { h, t } from '../../../host.ts'

export type LuaFnData = LuaFnStore & { file: string; error?: string }

/**
 * GameTest 的 Lua 函数库（服务端 uekit/gt-luafn/store.ts）：编辑页的「脚本函数」节点、Lua 代码节点的「插入函数」、
 * 函数库弹窗共用一份。文件改了（这里存的、Agent 改的、拉下来的）服务端推 gm 事件，这里重读；推送断过又连上时补读一次
 */
export function useLuaFns(project: string) {
  const load = useLoad(() => pget<LuaFnData>(project, 'gtlua'), [project], 0, `gtlua/${project}`)
  useEffect(() => {
    if (!project) return
    const off = h().events.on('gm', (d) => {
      if ((d as { project?: string }).project === project) void load.reload()
    })
    return off
    // load.reload 是稳定的；只按项目重新订阅
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [project])
  useReconnect(h().events, () => project && void load.reload())
  const error = load.error || load.data?.error || ''
  const save = async (next: LuaFnStore) => {
    // 整份写回：手上这份是文件坏着时读到的（空的、或坏之前的），文件一修好就会把它盖掉。先重读，读到了再存
    if (error || !load.data) {
      void load.reload()
      throw new Error(error || t('函数库还没读完，等一下再存'))
    }
    const r = await ppost<LuaFnStore>(project, 'gtlua', next)
    load.setData({ ...r, file: load.data?.file ?? '' })
    return r
  }
  return {
    data: load.data,
    loading: load.loading,
    error,
    save,
    reload: load.reload,
  }
}
