import { Box, ChevronDown, ChevronRight, Copy, ImageIcon, Wand2 } from 'lucide-react'
import { useState } from 'react'
import { t } from '@shared/i18n'
import { parseResult, type ImageJob } from '@shared/gpt-image/types'
import { copyText } from '@/lib/copy-text'
import { IconButton } from '@/components/ui/icon-button'
import { Lightbox } from '@/components/ui/lightbox'
import { StatusPill } from '@/components/ui/status-pill'
import type { ToolCardProps } from '../../../../../sdk/web.ts'
import { h } from '../../../host.ts'
import { JobRow } from './JobRow.tsx'
import { useGptImageStatus } from './use-status.ts'

const base = (p: string) => p.split(/[\\/]/).pop() ?? p

/** 这次调用是哪几个任务：同一对话可能同时有好几次调用，按摘要（服务端取的 prompt / 修改要求前 80 字）对上 */
export function jobsOfCall(jobs: ImageJob[], taskId: string | undefined, args: Record<string, unknown>, edit: boolean) {
  const mine = jobs.filter((j) => (!taskId || j.taskId === taskId) && j.edit === edit)
  const keys = new Set<string>()
  if (edit) keys.add(String(args.instruction || (args.remove_background ? '移除背景' : '按评论修改')).slice(0, 80))
  else if (Array.isArray(args.items))
    for (const it of args.items)
      keys.add(String(typeof it === 'string' ? it : ((it as { prompt?: string })?.prompt ?? '')).slice(0, 80))
  else keys.add(String(args.prompt ?? '').slice(0, 80))
  const hit = mine.filter((j) => keys.has(j.summary))
  return hit.length ? hit : mine
}

/** 卡片标题上的一句：生了什么、改了什么 */
function titleOf(args: Record<string, unknown>, edit: boolean) {
  if (edit) {
    const what = String(args.instruction ?? '') || (args.remove_background ? t('去背景') : t('按图上的意见修改'))
    return args.image_path ? `${base(String(args.image_path))} · ${what}` : what
  }
  if (Array.isArray(args.items) && args.items.length) return t('一批 {n} 张', { n: args.items.length })
  return String(args.prompt ?? '')
}

/**
 * 对话里 Agent 调 gptimage_generate / gptimage_edit 那一行下面的卡片：跑着时显示排队、生成进度（推送，不轮询），
 * 出图后显示缩略图（点开看大图），说明和需求单的写法提醒折起来。卡片默认展开，人点过就按人点的
 */
export function ImageToolCard({ args, output, running, failed, taskId, edit }: ToolCardProps & { edit: boolean }) {
  const { jobs } = useGptImageStatus(running)
  const [manual, setManual] = useState<boolean>()
  const [big, setBig] = useState<number>()
  const res = running ? undefined : parseResult(output)
  const files = res?.files ?? []
  const models = res?.models ?? []
  const live = running ? jobsOfCall(jobs, taskId, args, edit) : []
  const err = failed || res?.ok === false
  const open = manual ?? true
  const Icon = edit ? Wand2 : ImageIcon
  const pill = running ? (
    <StatusPill tone="run" spin>
      {live.some((j) => j.state === 'running') ? t('生成中') : t('排队')}
    </StatusPill>
  ) : err ? (
    <StatusPill tone="err">{t('失败')}</StatusPill>
  ) : (
    <StatusPill tone="ok">
      {models.length
        ? t('{n} 张 · {m} 个模型', { n: files.length, m: models.length })
        : t('{n} 张', { n: files.length })}
    </StatusPill>
  )
  const notes = [...(res?.warnings ?? []), ...(res?.notes ?? [])]
  const images = files.map((f) => ({
    src: h().api.url(`/image?path=${encodeURIComponent(f.path)}`),
    name: base(f.path),
  }))
  return (
    <div className="gi:text-footnote" data-gi-card={running ? 'running' : err ? 'failed' : 'done'}>
      <div className="gi:flex gi:min-w-0 gi:items-center gi:gap-2 gi:px-2.5 gi:py-1.5">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setManual(!open)}
          className="gi:flex gi:min-w-0 gi:flex-1 gi:items-center gi:gap-2 gi:text-left"
        >
          {open ? (
            <ChevronDown className="gi:h-3.5 gi:w-3.5 gi:shrink-0 gi:text-subtle" />
          ) : (
            <ChevronRight className="gi:h-3.5 gi:w-3.5 gi:shrink-0 gi:text-subtle" />
          )}
          <Icon className="gi:h-3.5 gi:w-3.5 gi:shrink-0 gi:text-muted" />
          <span className="gi:shrink-0 gi:text-muted">{edit ? t('GPT 改图') : t('GPT 生图')}</span>
          <span className="gi:min-w-0 gi:truncate gi:text-fg" title={titleOf(args, edit)}>
            {titleOf(args, edit)}
          </span>
        </button>
        {pill}
      </div>
      {open && (
        <div className="gi:flex gi:flex-col gi:gap-2 gi:px-2.5 gi:pb-2.5">
          {running &&
            (live.length ? (
              live.map((j) => <JobRow key={j.id} job={j} />)
            ) : (
              <p className="gi:text-subtle">{t('等待开始…')}</p>
            ))}
          {!running && res?.error && <p className="gi:whitespace-pre-wrap gi:text-danger">{res.error}</p>}
          {!running && !res && failed && output && (
            <p className="gi:whitespace-pre-wrap gi:text-danger">{output.slice(0, 600)}</p>
          )}
          {!!files.length && (
            <div className="gi:flex gi:flex-wrap gi:gap-2">
              {files.map((f, i) => (
                <button
                  key={f.path}
                  type="button"
                  onClick={() => setBig(i)}
                  title={`${f.path}${f.width ? `\n${f.width}×${f.height}` : ''}`}
                  className="gi:overflow-hidden gi:rounded-md gi:border gi:border-line gi:bg-sel"
                >
                  <img
                    src={images[i].src}
                    alt={images[i].name}
                    loading="lazy"
                    className="gi:h-28 gi:w-28 gi:object-contain"
                  />
                </button>
              ))}
            </div>
          )}
          {!!models.length && (
            <ul className="gi:flex gi:flex-col gi:gap-1" data-gi-models>
              {models.map((m) => (
                <li
                  key={m.path}
                  className="gi:flex gi:min-w-0 gi:items-center gi:gap-2 gi:rounded-md gi:border gi:border-line gi:px-2 gi:py-1"
                >
                  <Box className="gi:h-3.5 gi:w-3.5 gi:shrink-0 gi:text-muted" />
                  <span className="gi:shrink-0 gi:text-muted">
                    {m.kind === 'blend' ? t('Blender 模型') : m.kind === 'archive' ? t('压缩包') : t('模型')}
                  </span>
                  <span className="gi:min-w-0 gi:flex-1 gi:truncate gi:text-fg" title={m.path}>
                    {base(m.path)}
                  </span>
                  <span className="gi:shrink-0 gi:text-subtle">
                    {m.kb >= 1024 ? `${(m.kb / 1024).toFixed(1)} MB` : `${m.kb} KB`}
                  </span>
                  <IconButton
                    icon={Copy}
                    size="2xs"
                    label={t('复制路径')}
                    onClick={() => void copyText(m.path, { done: t('已复制') })}
                  />
                </li>
              ))}
            </ul>
          )}
          {res?.items && res.items.some((x) => !x.ok) && (
            <ul className="gi:flex gi:flex-col gi:gap-0.5 gi:text-danger">
              {res.items.map((x, i) =>
                x.ok ? null : <li key={i}>{t('第 {n} 项：{error}', { n: i + 1, error: x.error ?? '' })}</li>,
              )}
            </ul>
          )}
          {!!notes.length && (
            <details className="gi:text-subtle">
              <summary className="gi:cursor-pointer gi:select-none">{t('说明 {n} 条', { n: notes.length })}</summary>
              <ul className="gi:mt-1 gi:flex gi:list-disc gi:flex-col gi:gap-0.5 gi:pl-5 gi:whitespace-pre-wrap">
                {notes.map((n, i) => (
                  <li key={i}>{n}</li>
                ))}
              </ul>
            </details>
          )}
        </div>
      )}
      <Lightbox images={images} index={big} onClose={() => setBig(undefined)} />
    </div>
  )
}
