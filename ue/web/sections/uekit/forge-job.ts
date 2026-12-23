import { useEffect, useState } from 'react'
import { op } from '../../api.ts'
import type { ForgeJob } from './Forge.tsx'

/**
 * AssetForge 页底部显示的作业：正在跑的，或跑完还没被关掉的。平时由 forge.job 推送更新（Forge.tsx 收）；
 * catchUp 在推送断过又连上时调：重拉清单，再按 UE 现在的结果对一遍作业，不然作业早就跑完了还停在断开前的进度
 */
export function useForgeJob(project: string, installed: boolean | undefined) {
  const [job, setJob] = useState<ForgeJob>()
  useEffect(() => {
    if (!installed) return
    // 页面打开时可能已经有作业在跑（Agent 或别的页面发起的）
    void op<{ job?: ForgeJob }>(project, 'forge.job')
      .then((r) => r.job?.status === 'running' && setJob(r.job))
      .catch(() => undefined)
  }, [project, installed])
  const catchUp = (reload: () => void) => {
    // 没装时不读：读清单会顺手在项目里建配置根、起后台编辑器
    if (!installed) return
    reload()
    // 断开期间新开的作业会接着推进度过来，这里只管断开前在跑的那个；按编号问：最近一个可能已经是别的了
    if (job?.status !== 'running') return
    void op<{ job?: ForgeJob }>(project, 'forge.job', { id: job.id })
      .then((r) => r.job && setJob((old) => (old?.id === job.id ? r.job : old)))
      .catch(() => undefined)
  }
  return { job, setJob, catchUp }
}
