import { BookOpen, Download } from 'lucide-react'
import { useEffect, useState } from 'react'
import { t } from '@shared/i18n'
import { Button } from '@/components/ui/button'
import { InstallToAgentDialog } from '@/components/library/agent-install/InstallToAgentDialog'
import { h } from '../../../host.ts'

interface SkillRow {
  name: string
  description: string
}

/**
 * 插件带的技能（gpt-image、material-from-reference……）：面板里的对话自动带上，不用装。
 * 要在面板外直接用某个 CLI 时，点「安装到 Agent…」用面板的共用弹窗选一个 Agent 装（面板 ADR 0100，
 * 装到哪、有没有记账、会不会被别的 Agent 读到都由面板管；以前这里只能装进 Claude Code）
 */
export function SkillCard() {
  const api = h().api
  const [st, setSt] = useState<{ skills?: SkillRow[]; error?: string }>({})
  const [open, setOpen] = useState('')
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
        <span className="gi:text-body gi:font-medium gi:text-fg">{t('自带技能')}</span>
      </div>
      <p className="gi:text-footnote gi:text-muted">
        {t('面板里的对话会自动带上这些技能，不用装。要在面板外直接用某个 CLI 时，再把技能安装到那个 Agent。')}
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
          <Button size="sm" variant="secondary" onClick={() => setOpen(s.name)} className="gi:shrink-0">
            <Download className="gi:h-3.5 gi:w-3.5" />
            {t('安装到 Agent…')}
          </Button>
        </div>
      ))}
      {st.error && <p className="gi:text-footnote gi:text-danger">{st.error}</p>}
      {open && <InstallToAgentDialog skill={open} onClose={() => setOpen('')} />}
    </div>
  )
}
