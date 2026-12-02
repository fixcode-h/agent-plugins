import type { ImageJob } from '@shared/gpt-image/types'
import { JobRow } from './JobRow.tsx'

const now = Date.now()
const SAMPLES: ImageJob[] = [
  {
    id: 'a',
    taskId: 'x',
    summary: '背包里的药水瓶图标',
    edit: false,
    state: 'queued',
    queuedAt: now,
    overall: 0,
    phase: 'queued',
    message: '排队中：已有 5 个对话在同时生成（上限 5）',
  },
  {
    id: 'b',
    taskId: 'x',
    summary: '黄昏森林空地',
    edit: false,
    state: 'running',
    queuedAt: now,
    overall: 67,
    phase: 'generate',
    percent: 69,
    message: '布置场景 69%',
  },
  {
    id: 'c',
    taskId: 'x',
    summary: '一套技能图标',
    edit: false,
    state: 'running',
    queuedAt: now,
    overall: 41,
    phase: 'generate',
    percent: 40,
    stale: true,
    message: '[2/6] 正在生成',
    item: 2,
    items: 6,
  },
]

/** 设置 →「组件」里的示例：排队、生成中、批量里的一项（进度沿用上次看到的） */
export function JobSpecimen() {
  return (
    <div className="gi:flex gi:w-80 gi:flex-col gi:gap-3">
      {SAMPLES.map((j) => (
        <JobRow key={j.id} job={j} />
      ))}
    </div>
  )
}
