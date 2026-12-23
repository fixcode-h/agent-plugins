import { useEffect, useState } from 'react'
import { JOBS_EVENT, STATUS_EVENT, type GptImageStatus, type ImageJob } from '@shared/gpt-image/types'
import { useReconnect } from '../../../../../sdk/reconnect.ts'
import { h } from '../../../host.ts'

/**
 * 插件状态：打开时取一次，之后靠服务端推送（扩展连上 / 断开推 status，任务变化推 jobs），不定时拉接口；
 * 推送断过又连上时补取一次（断开期间扩展连上了、任务跑完了，推送不会补发）。
 * 插件页的状态面板和对话里的生图卡片都用它；fetchNow 为 false 时只听推送
 */
export function useGptImageStatus(fetchNow = true) {
  const host = h()
  const [status, setStatus] = useState<GptImageStatus>()
  const [jobs, setJobs] = useState<ImageJob[]>([])
  const [error, setError] = useState('')
  const load = () =>
    host.api
      .get<GptImageStatus>('/status')
      .then((s) => {
        setStatus(s)
        setJobs(s.jobs)
        setError('')
      })
      .catch((e: Error) => setError(e.message))
  useEffect(() => {
    // 对话里已经跑完的卡片不用取（翻历史时一屏几十张卡片不该各发一次请求）
    if (fetchNow) void load()
    // 只在打开时取一次，之后靠推送
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  host.events.useEvent(STATUS_EVENT, (d) => {
    const s = d as GptImageStatus
    setStatus(s)
    setJobs(s.jobs)
  })
  host.events.useEvent(JOBS_EVENT, (d) => setJobs(d as ImageJob[]))
  // 和打开时一样：对话里已经跑完的卡片不取
  useReconnect(host.events, () => fetchNow && void load())
  return { status, jobs, error, reload: load }
}
