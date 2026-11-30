import { useEffect, useState } from 'react'
import { request } from '@panel/web/src/lib/api'
import { t } from '../../../host.ts'

/** 计划内容的 id（web/index.tsx 登记的 scheduleContents）：面板存成 <插件 id>:<内容 id> */
export const GT_SCHEDULE_ID = 'gametest-regression'
export const GT_SCHEDULE_KIND = `ue:${GT_SCHEDULE_ID}`

interface ScheduleLite {
  id: string
  projectId: string
  enabled: boolean
  repeat: string
  at: string
  content?: { kind?: string; config?: Record<string, unknown> }
}

const hhmm = (iso: string) => {
  const d = new Date(iso)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

function labelOf(s: ScheduleLite, tag: string) {
  const when =
    s.repeat === 'daily'
      ? t('每天 {t}', { t: hhmm(s.at) })
      : s.repeat === 'workdays'
        ? t('工作日 {t}', { t: hhmm(s.at) })
        : s.repeat === 'weekly'
          ? t('每周 {t}', { t: hhmm(s.at) })
          : new Date(s.at).toLocaleString()
  return t('{when} 跑 {what}', { when, what: tag ? t('标签 {tag}', { tag }) : t('全部脚本') })
}

/**
 * 这个项目里「跑 GameTest 回归集」的计划（总览顶上那块）：读面板的计划列表，只在打开总览时读一次；
 * 改计划在「计划」页，回来再打开总览就是新的（不轮询）
 */
export function useGtSchedules(project: string) {
  const [list, setList] = useState<{ id: string; tag: string; label: string }[]>([])
  useEffect(() => {
    let off = false
    request<ScheduleLite[]>('/schedules')
      .then((all) => {
        if (off) return
        setList(
          all
            .filter((s) => s.projectId === project && s.enabled && s.content?.kind === GT_SCHEDULE_KIND)
            .map((s) => {
              const tag = typeof s.content?.config?.tag === 'string' ? s.content.config.tag : ''
              return { id: s.id, tag, label: labelOf(s, tag) }
            }),
        )
      })
      // 旧面板没有计划内容、接口出错：不显示这块，照样能手动新建
      .catch(() => undefined)
    return () => {
      off = true
    }
  }, [project])
  return list
}
