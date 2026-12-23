import { reloadOutcome, type LuaReloadRes } from '../../../shared/lua-reload/result.ts'
import { h, t } from '../../host.ts'

/** 「重载」按钮做完后的提示（页头「重载改过的模块」和模块页每行的重载共用）：没换完的要说出来，不只报成功 */
export function toastReload(r: LuaReloadRes) {
  const { toast } = h()
  const o = reloadOutcome(r)
  const bad = [
    ...o.failed.map((i) => `${i.module}：${i.error ?? ''}`),
    ...(o.truncated ? [t('Lua 堆太大没走完，可能还有旧函数没换：在设置里调大「走堆上限」')] : []),
  ]
  if (bad.length) return toast.error(bad.join('\n'))
  const done = t('已重载 {n} 个模块', { n: o.done.length })
  const took = o.ms === undefined ? '' : ` · ${t('用时 {d}', { d: `${o.ms} ms` })}`
  // walk 只在桥接自己换（require 兜底、按文件）时才有；项目自己的热重载留什么由项目定，不替它说
  const kept = r.walk ? `\n${t('表里已有的数据保留，模块顶部 local 重新初始化')}` : ''
  toast.success(done + took + kept)
}
