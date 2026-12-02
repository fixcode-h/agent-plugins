import { BookOpen } from 'lucide-react'
import { useEffect, useState } from 'react'
import { t } from '@shared/i18n'
import { toast } from '@/lib/toast'
import { Button } from '@/components/ui/button'
import { StatusPill, type StatusTone } from '@/components/ui/status-pill'
import { h } from '../../../host.ts'

type SkillState = 'missing' | 'same' | 'changed'

const LOOK: Record<SkillState, { tone: StatusTone; label: () => string; button: () => string }> = {
  missing: { tone: 'idle', label: () => t('没装'), button: () => t('安装到 Claude Code') },
  same: { tone: 'ok', label: () => t('已装，是最新的'), button: () => t('重新安装') },
  changed: { tone: 'wait', label: () => t('已装，不是这一版'), button: () => t('更新到这一版') },
}

/**
 * 把插件带的技能 gpt-image 装进 Claude Code 的用户级技能目录（用户 2026-12-02 要的按钮）：
 * 面板里的对话用不着（插件技能按需推送），这是给在面板外直接开 Claude Code 时也认得这套需求单写法。
 * 装到哪、比没比对由面板的共用能力（server/skills/cli-install）决定，这里只画状态和按钮
 */
export function SkillCard() {
  const api = h().api
  const [st, setSt] = useState<{ state?: SkillState; root?: string; error?: string }>({})
  const [busy, setBusy] = useState(false)
  const load = () =>
    api
      .get<{ state: SkillState; root: string }>('/skill')
      .then(setSt)
      .catch((e: Error) => setSt({ error: e.message }))
  useEffect(() => {
    void load()
    // 只在打开插件页时查一次，装完自己再查
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const install = async () => {
    setBusy(true)
    try {
      const r = await api.post<{ dir: string }>('/skill/install', { cli: 'claude' })
      toast.success(t('已装到 {dir}，新开的 Claude Code 会话就能用', { dir: r.dir }))
      await load()
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  const look = st.state ? LOOK[st.state] : undefined
  return (
    <div
      className="gi:flex gi:flex-col gi:gap-2 gi:rounded-lg gi:border gi:border-line gi:bg-card gi:px-3.5 gi:py-3"
      data-gi-skill={st.state ?? 'unknown'}
    >
      <div className="gi:flex gi:items-center gi:gap-2">
        <BookOpen className="gi:h-4 gi:w-4 gi:shrink-0 gi:text-muted" />
        <span className="gi:text-body gi:font-medium gi:text-fg">{t('技能 gpt-image')}</span>
        {look && <StatusPill tone={look.tone}>{look.label()}</StatusPill>}
        <span className="gi:flex-1" />
        {look && (
          <Button
            size="sm"
            variant={st.state === 'same' ? 'secondary' : 'primary'}
            disabled={busy}
            onClick={() => void install()}
          >
            {look.button()}
          </Button>
        )}
      </div>
      <p className="gi:text-footnote gi:text-muted">
        {t(
          '面板里的对话会自动带上这个技能，不用装。要在面板外直接用 Claude Code 生图时，装到 Claude Code 的技能目录：',
        )}
        {st.root && <code className="gi:ml-1 gi:font-mono gi:text-subtle">{st.root}</code>}
      </p>
      {st.error && <p className="gi:text-footnote gi:text-danger">{st.error}</p>}
    </div>
  )
}
