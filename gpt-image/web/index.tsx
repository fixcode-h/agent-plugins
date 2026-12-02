import { lazy, Suspense } from 'react'
import type { ActivateWeb, ToolCardProps } from '../../sdk/web.ts'
import { TOOL_EDIT, TOOL_GENERATE } from '../shared/gpt-image/types.ts'
import { setHost } from './host.ts'

const StatusPanel = lazy(() =>
  import('./src/components/gpt-image/GptImageStatusPanel.tsx').then((m) => ({ default: m.GptImageStatusPanel })),
)
const Card = lazy(() =>
  import('./src/components/gpt-image/ImageToolCard.tsx').then((m) => ({ default: m.ImageToolCard })),
)
const Specimen = lazy(() => import('./src/components/gpt-image/Specimen.tsx').then((m) => ({ default: m.JobSpecimen })))

/**
 * GPT 生图插件的网页入口：
 * - 设置 → 插件 → GPT 生图 的状态面板（连接状态、一键安装扩展、任务、额度）；
 * - 对话里 gptimage_generate / gptimage_edit 那一行下面的卡片（进度、缩略图）；
 * - 设置 →「组件」里的任务行示例
 */
const activate: ActivateWeb = (host) => {
  setHost(host)
  const card = (edit: boolean) => (p: ToolCardProps) => (
    <Suspense fallback={null}>
      <Card {...p} edit={edit} />
    </Suspense>
  )
  return {
    Status: () => (
      <Suspense fallback={null}>
        <StatusPanel />
      </Suspense>
    ),
    toolCards: [
      { id: 'generate', tool: TOOL_GENERATE, Card: card(false) },
      { id: 'edit', tool: TOOL_EDIT, Card: card(true) },
    ],
    specimens: [
      {
        id: 'job-row',
        label: 'GPT 生图 · JobRow',
        tune: ['progress', 'statusPill'],
        Specimen: () => (
          <Suspense fallback={null}>
            <Specimen />
          </Suspense>
        ),
      },
    ],
  }
}

export default activate
