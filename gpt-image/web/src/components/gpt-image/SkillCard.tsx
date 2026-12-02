import { BookOpen } from 'lucide-react'
import { useEffect, useState } from 'react'
import { t } from '@shared/i18n'
import { toast } from '@/lib/toast'
import { Button } from '@/components/ui/button'
import { StatusPill, type StatusTone } from '@/components/ui/status-pill'
import { h } from '../../../host.ts'

type SkillState = 'missing' | 'same' | 'changed'
interface SkillRow {
  name: string
  description: string
  state: SkillState
}

const LOOK: Record<SkillState, { tone: StatusTone; label: () => string; button: () => string }> = {
  missing: { tone: 'idle', label: () => t('没装'), button: () => t('安装到 Claude Code') },
  same: { tone: 'ok', label: () => t('已装，是最新的'), button: () => t('重新安装') },
  changed: { tone: 'wait', label: () => t('已装，不是这一版'), button: () => t('更新到这一版') },
}

/**
 * 把插件带的技能（gpt-image、material-from-reference……）装进 Claude Code 的用户级技能目录（用户 2026-12-02 要的按钮）：
 * 面板里的对话用不着（插件技能按需推送），这是给在面板外直接开 Claude Code 时也能用。
 * 包里有几个技能就列几行（服务端扫 skills/），装到哪、比没比对由面板的共用能力（server/skills/cli-install）决定
 */
export function SkillCard() {
  const api = h().api
  const [st, setSt] = useState<{ skills?: SkillRow[]; root?: string; error?: string }>({})
  const [busy, setBusy] = useState('')
  const load = () =>
    api
      .get<{ skills: SkillRow[]; root: string }>('/skills')
      .then(setSt)
      .catch((e: Error) => setSt({ error: e.message }))
  useEffect(() => {
    void load()
    // 只在打开插件页时查一次，装完自己再查
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const install = async (names: string[]) => {
    setBusy(names.join(','))
    try {
      let dir = ''
      for (const name of names) dir = (await api.post<{ dir: string }>('/skill/install', { cli: 'claude', name })).dir
      toast.success(
        names.length > 1
          ? t('{n} 个技能已装到 {dir}，新开的 Claude Code 会话就能用', {
              n: names.length,
              dir: st.root ?? dir,
            })
          : t('已装到 {dir}，新开的 Claude Code 会话就能用', { dir }),
      )
      await load()
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBusy('')
    }
  }
  const skills = st.skills ?? []
  const pending = skills.filter((s) => s.state !== 'same').map((s) => s.name)
  return (
    <div
      className="gi:flex gi:flex-col gi:gap-2 gi:rounded-lg gi:border gi:border-line gi:bg-card gi:px-3.5 gi:py-3"
      data-gi-skills={skills.map((s) => `${s.name}:${s.state}`).join(' ')}
    >
      <div className="gi:flex gi:items-center gi:gap-2">
        <BookOpen className="gi:h-4 gi:w-4 gi:shrink-0 gi:text-muted" />
        <span className="gi:text-body gi:font-medium gi:text-fg">{t('自带技能')}</span>
        <span className="gi:flex-1" />
        {pending.length > 1 && (
          <Button size="sm" disabled={!!busy} onClick={() => void install(pending)}>
            {t('全部装到 Claude Code')}
          </Button>
        )}
      </div>
      <p className="gi:text-footnote gi:text-muted">
        {t('面板里的对话会自动带上这些技能，不用装。要在面板外直接用 Claude Code 时，装到 Claude Code 的技能目录：')}
        {st.root && <code className="gi:ml-1 gi:font-mono gi:text-subtle">{st.root}</code>}
      </p>
      {skills.map((s) => {
        const look = LOOK[s.state]
        return (
          <div
            key={s.name}
            className="gi:flex gi:items-start gi:gap-2 gi:border-t gi:border-line gi:pt-2"
            data-gi-skill={`${s.name}:${s.state}`}
          >
            <div className="gi:flex gi:min-w-0 gi:flex-1 gi:flex-col gi:gap-0.5">
              <div className="gi:flex gi:items-center gi:gap-2">
                <code className="gi:font-mono gi:text-footnote gi:text-fg">{s.name}</code>
                <StatusPill tone={look.tone}>{look.label()}</StatusPill>
              </div>
              {s.description && (
                <p className="gi:line-clamp-2 gi:text-footnote gi:text-muted" title={s.description}>
                  {s.description}
                </p>
              )}
            </div>
            <Button
              size="sm"
              variant={s.state === 'same' ? 'secondary' : 'primary'}
              disabled={!!busy}
              onClick={() => void install([s.name])}
              className="gi:shrink-0"
            >
              {look.button()}
            </Button>
          </div>
        )
      })}
      {st.error && <p className="gi:text-footnote gi:text-danger">{st.error}</p>}
    </div>
  )
}
