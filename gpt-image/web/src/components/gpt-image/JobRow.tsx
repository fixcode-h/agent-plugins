import { t } from '@shared/i18n'
import type { ImageJob } from '@shared/gpt-image/types'
import { Progress } from '@/components/ui/progress'
import { StatusPill } from '@/components/ui/status-pill'

const PHASE: Record<string, () => string> = {
  queued: () => t('排队'),
  prepare: () => t('准备'),
  send: () => t('发送'),
  generate: () => t('生成中'),
  fetch: () => t('取图'),
  done: () => t('完成'),
}

/** 一个生图任务：阶段、谁发起的（面板外的接入方显示名字）、最近一条进度、总进度条（插件页的任务列表和对话卡片共用） */
export function JobRow({ job }: { job: ImageJob }) {
  const queued = job.state === 'queued'
  // 还没读到过 ChatGPT 页面上的百分比时进度条只闪动，不显示算出来的 6% 误导人
  const unknown = job.phase === 'generate' && job.percent == null
  return (
    <div className="gi:flex gi:flex-col gi:gap-1.5" data-gi-job={job.phase}>
      <div className="gi:flex gi:min-w-0 gi:items-center gi:gap-2">
        <StatusPill tone={queued ? 'idle' : 'run'} spin={!queued}>
          {PHASE[job.phase ?? 'queued']?.() ?? job.phase}
          {job.items ? ` ${job.item}/${job.items}` : ''}
        </StatusPill>
        {job.client && (
          <span className="gi:shrink-0 gi:text-footnote gi:text-fg" data-gi-job-client={job.client}>
            {job.client}
          </span>
        )}
        <span className="gi:min-w-0 gi:flex-1 gi:truncate gi:text-footnote gi:text-muted" title={job.message}>
          {job.message || job.summary}
        </span>
        <span
          className="gi:shrink-0 gi:text-footnote gi:text-subtle gi:tabular-nums"
          title={job.stale ? t('上次切到这个对话时看到的进度') : undefined}
        >
          {unknown ? '…' : `${Math.round(job.overall)}%${job.stale ? '*' : ''}`}
        </span>
      </div>
      <Progress
        value={job.overall}
        tone={queued ? 'accent' : 'run'}
        size="xs"
        label={t('生图进度')}
        indeterminate={unknown}
      />
    </div>
  )
}
