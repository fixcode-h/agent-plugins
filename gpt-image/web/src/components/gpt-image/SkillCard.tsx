import { BookOpen, Link2 } from 'lucide-react'
import { useEffect, useState } from 'react'
import { t } from '@shared/i18n'
import { Button } from '@/components/ui/button'
import { h } from '../../../host.ts'

interface SkillRow {
  name: string
  description: string
}

/**
 * 插件带的技能（gpt-image、material-from-reference……）：面板里的对话自动带上，不用装。
 * 两个技能都要配合生图工具才能用，单独装一份没用，所以不给「安装到 Agent」；
 * 面板外要用，在「挂载到 Agent」里连工具一起勾（面板 ADR 0113）
 */
export function SkillCard() {
  const api = h().api
  const [st, setSt] = useState<{ skills?: SkillRow[]; error?: string }>({})
  const { openSettings } = h().hooks.useNav()
  useEffect(() => {
    api
      .get<{ skills: SkillRow[] }>('/skills')
      .then(setSt)
      .catch((e: Error) => setSt({ error: e.message }))
    // 只在打开插件页时查一次：技能列表随插件版本变，不随安装变
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const skills = st.skills ?? []
  return (
    <div
      className="gi:flex gi:flex-col gi:gap-2 gi:rounded-lg gi:border gi:border-line gi:bg-card gi:px-3.5 gi:py-3"
      data-gi-skills={skills.map((s) => s.name).join(' ')}
    >
      <div className="gi:flex gi:items-center gi:gap-2">
        <BookOpen className="gi:h-4 gi:w-4 gi:shrink-0 gi:text-muted" />
        <span className="gi:flex-1 gi:text-body gi:font-medium gi:text-fg">{t('自带技能')}</span>
        <Button size="sm" variant="secondary" onClick={() => openSettings('mounts')} className="gi:shrink-0">
          <Link2 className="gi:h-3.5 gi:w-3.5" />
          {t('挂载到 Agent…')}
        </Button>
      </div>
      <p className="gi:text-footnote gi:text-muted">
        {t('面板里的对话会自动带上这些技能，不用装。要在终端里的 Claude Code、Codex 用，去挂载页连生图工具一起勾上。')}
      </p>
      {skills.map((s) => (
        <div
          key={s.name}
          className="gi:flex gi:items-start gi:gap-2 gi:border-t gi:border-line gi:pt-2"
          data-gi-skill={s.name}
        >
          <div className="gi:flex gi:min-w-0 gi:flex-1 gi:flex-col gi:gap-0.5">
            <code className="gi:font-mono gi:text-footnote gi:text-fg">{s.name}</code>
            {s.description && (
              <p className="gi:line-clamp-2 gi:text-footnote gi:text-muted" title={s.description}>
                {s.description}
              </p>
            )}
          </div>
        </div>
      ))}
      {st.error && <p className="gi:text-footnote gi:text-danger">{st.error}</p>}
    </div>
  )
}
