import { Copy, FolderOpen, Puzzle, RefreshCw } from 'lucide-react'
import { useState } from 'react'
import { t } from '@shared/i18n'
import type { GptImageStatus, ImageJob } from '@shared/gpt-image/types'
import { copyText } from '@/lib/copy-text'
import { toast } from '@/lib/toast'
import { Button } from '@/components/ui/button'
import { IconButton } from '@/components/ui/icon-button'
import { StatusPill, type StatusTone } from '@/components/ui/status-pill'
import { h } from '../../../host.ts'
import { JobRow } from './JobRow.tsx'
import { ExternalMcpSection } from '@/components/settings/mcp/external/ExternalMcpSection'
import { SkillCard } from './SkillCard.tsx'
import { useGptImageStatus } from './use-status.ts'

/** 连接状态的一句话和颜色 */
function stateOf(s: GptImageStatus, waiting: boolean): { tone: StatusTone; label: string; text: string } {
  if (!s.listening) return { tone: 'err', label: t('没起来'), text: s.error || t('插件的本机服务没起来') }
  if (!s.connected)
    return waiting
      ? { tone: 'wait', label: t('等待连上'), text: t('装好扩展后这里会自动变成已连上（浏览器要开着）') }
      : { tone: 'idle', label: t('没连上'), text: t('浏览器扩展还没装，或浏览器没开') }
  if (s.extVersion && s.bundledVersion && s.extVersion !== s.bundledVersion)
    return {
      tone: 'wait',
      label: t('版本不对'),
      text: t('扩展 v{v} 不是插件带的 v{want}：手上的任务跑完会自己重新加载，也可以点「刷新扩展」', {
        v: s.extVersion,
        want: s.bundledVersion,
      }),
    }
  return {
    tone: 'ok',
    label: t('已连上'),
    text: t('扩展 v{v}，Agent 现在可以用 ChatGPT 网页生图', { v: s.extVersion ?? '?' }),
  }
}

/**
 * 设置 → 插件 → GPT 生图 的状态面板：连接状态、一键安装扩展、正在跑的任务、额度熔断。
 * 「一键安装」：浏览器不许网页或程序替用户装未上架的扩展，所以面板打开扩展管理页、在文件管理器里选中扩展目录、
 * 把路径复制到剪贴板，用户打开「开发者模式」后点「加载已解压的扩展程序」选它（或把文件夹拖进页面）；之后插件升级时扩展自己重新加载
 */
export function GptImageStatusPanel() {
  const { status: s, jobs, error, reload } = useGptImageStatus()
  const [busy, setBusy] = useState('')
  const [waiting, setWaiting] = useState(false)
  const api = h().api
  if (!s) return error ? <p className="gi:text-footnote gi:text-danger">{error}</p> : null
  const st = stateOf(s, waiting)
  const run = async (key: string, f: () => Promise<unknown>) => {
    setBusy(key)
    try {
      await f()
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBusy('')
    }
  }
  const install = (browser?: { id: string; name: string }) =>
    run(browser?.id ?? 'reveal', async () => {
      const r = await api.post<{ dir: string }>('/install', { browser: browser?.id })
      // 「加载已解压的扩展程序」弹出的选择窗口里可以直接粘贴路径，不想拖文件夹时用
      await copyText(r.dir, { fail: false })
      setWaiting(true)
      toast.success(
        browser
          ? t(
              '已打开 {name} 的扩展页面、选中了扩展文件夹（路径已复制）：打开「开发者模式」，点「加载已解压的扩展程序」选它',
              {
                name: browser.name,
              },
            )
          : t('已选中扩展文件夹（路径已复制）'),
      )
    })
  const refresh = () =>
    run('reload', async () => {
      await api.post('/reload')
      toast.success(t('扩展正在重新加载，几秒后会重新连上'))
    })
  const quotaMin = s.quota ? Math.max(1, Math.ceil((s.quota.until - Date.now()) / 60_000)) : 0
  return (
    <div className="gi:flex gi:flex-col gi:gap-3" data-gi-status={st.tone}>
      <div className="gi:flex gi:flex-col gi:gap-2 gi:rounded-lg gi:border gi:border-line gi:bg-card gi:px-3.5 gi:py-3">
        <div className="gi:flex gi:items-center gi:gap-2">
          <Puzzle className="gi:h-4 gi:w-4 gi:shrink-0 gi:text-muted" />
          <span className="gi:text-body gi:font-medium gi:text-fg">{t('浏览器扩展')}</span>
          <StatusPill tone={st.tone} spin={st.tone === 'wait' && !s.connected}>
            {st.label}
          </StatusPill>
          <span className="gi:flex-1" />
          <IconButton icon={RefreshCw} size="xs" label={t('刷新状态')} onClick={() => void reload()} />
        </div>
        <p className="gi:text-footnote gi:text-muted">{st.text}</p>
        {s.listening && (
          <div className="gi:flex gi:flex-wrap gi:items-center gi:gap-2">
            {s.browsers.map((b) => (
              <Button
                key={b.id}
                size="sm"
                variant={s.connected ? 'secondary' : 'primary'}
                disabled={!!busy}
                onClick={() => void install(b)}
              >
                {s.connected ? t('重新安装到 {name}', { name: b.name }) : t('安装到 {name}', { name: b.name })}
              </Button>
            ))}
            {!s.browsers.length && (
              <Button size="sm" disabled={!!busy} onClick={() => void install()}>
                <FolderOpen className="gi:h-3.5 gi:w-3.5" />
                {t('打开扩展文件夹')}
              </Button>
            )}
            {s.connected && (
              <Button size="sm" variant="secondary" disabled={!!busy} onClick={() => void refresh()}>
                {t('刷新扩展')}
              </Button>
            )}
          </div>
        )}
        {!s.connected && s.listening && (
          <ol className="gi:list-decimal gi:pl-5 gi:text-footnote gi:text-subtle gi:leading-relaxed">
            <li>{t('点上面的按钮：会打开浏览器的扩展页面，并在文件管理器里选中扩展文件夹')}</li>
            <li>
              {t('在扩展页面右上角打开「开发者模式」，点「加载已解压的扩展程序」，选这个文件夹（或把它拖进页面）')}
            </li>
            <li>{t('打开 chatgpt.com 并登录；扩展图标显示 ON 就是连上了。以后插件升级时扩展会自己更新')}</li>
          </ol>
        )}
        {s.extensionDir && (
          <div className="gi:flex gi:min-w-0 gi:items-center gi:gap-1.5 gi:text-footnote gi:text-subtle">
            <span className="gi:shrink-0">{t('扩展文件夹')}</span>
            <code className="gi:min-w-0 gi:truncate gi:font-mono" title={s.extensionDir}>
              {s.extensionDir}
            </code>
            <IconButton
              icon={Copy}
              size="2xs"
              label={t('复制路径')}
              onClick={() => void copyText(s.extensionDir, { done: t('已复制') })}
            />
          </div>
        )}
      </div>
      {s.quota && (
        <p className="gi:rounded-lg gi:bg-warning/10 gi:px-3 gi:py-2 gi:text-footnote gi:text-warning">
          {t('ChatGPT 生图额度或频率受限，约 {n} 分钟后恢复：{text}', {
            n: quotaMin,
            text: s.quota.text.slice(0, 160),
          })}
        </p>
      )}
      <Jobs jobs={jobs} max={s.maxParallel} />
      {/* 接入其他 Agent：面板的共用一节，设置 →「MCP」→ GPT 生图 里也是它（面板 ADR 0098） */}
      <ExternalMcpSection source="plugin:gpt-image" />
      <SkillCard />
    </div>
  )
}

function Jobs({ jobs, max }: { jobs: ImageJob[]; max: number }) {
  return (
    <div className="gi:flex gi:flex-col gi:gap-2 gi:rounded-lg gi:border gi:border-line gi:bg-card gi:px-3.5 gi:py-3">
      <div className="gi:flex gi:items-center gi:gap-2 gi:text-body gi:font-medium gi:text-fg">
        {t('生成任务')}
        <span className="gi:text-footnote gi:font-normal gi:text-subtle">
          {t('{n} 个 · 同时最多 {max} 个对话', { n: jobs.length, max })}
        </span>
      </div>
      {jobs.length ? (
        jobs.map((j) => <JobRow key={j.id} job={j} />)
      ) : (
        <p className="gi:text-footnote gi:text-subtle">{t('空闲')}</p>
      )}
    </div>
  )
}
