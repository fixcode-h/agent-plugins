import {
  Backpack,
  ImagePlus,
  LayoutDashboard,
  ListChecks,
  LogIn,
  Sparkles,
  Store,
  UserRound,
  type LucideIcon,
} from 'lucide-react'
import { t } from '@shared/i18n'
import { Card } from '@/components/ui/card'
import { designPresets, type DesignPresetKind } from '@shared/chat/presets'

/**
 * 预设示例的图标按名字取（shared 的注册表只存名字，不带网页依赖）。只引用用得到的几个：
 * 整个 lucide 打进插件包太大；新示例用了这里没有的图标时加一行，认不得的显示 Sparkles
 */
const ICONS: Record<string, LucideIcon> = {
  Backpack,
  ImagePlus,
  LayoutDashboard,
  ListChecks,
  LogIn,
  Store,
  UserRound,
}

/**
 * 设计对话还没有消息时的示例卡片（面板插件接口 24 的 ConversationKit.Empty）：点一下把示例话填进输入框，
 * 用户改好再发，不直接发出去（示例里的尺寸、风格多半要按自己的项目改）
 */
export function DesignStarters({ kind, fill }: { kind: DesignPresetKind; fill: (text: string) => void }) {
  const presets = designPresets(kind)
  if (!presets.length) return null
  return (
    <div className="ud:flex ud:flex-col ud:gap-3 ud:py-2">
      <div className="ud:flex ud:flex-col ud:gap-0.5">
        <p className="ud:text-body ud:font-medium ud:text-fg">{t('从示例开始')}</p>
        <p className="ud:text-footnote ud:text-muted">{t('点一下填进输入框，改成你要的再发送')}</p>
      </div>
      {/* 对话栏宽窄不定（设计页的窄栏、放大后的整页）：按最小宽度自动排几列 */}
      <div className="ud:grid ud:grid-cols-[repeat(auto-fill,minmax(180px,1fr))] ud:gap-2">
        {presets.map((p) => {
          const Icon = ICONS[p.icon] ?? Sparkles
          const title = p.title()
          return (
            <Card
              key={p.id}
              as="button"
              interactive
              padding="sm"
              title={t('填进输入框：{title}', { title })}
              onClick={() => fill(p.prompt)}
              className="ud:flex ud:min-w-0 ud:items-start ud:gap-2.5"
            >
              <span className="ud:grid ud:h-7 ud:w-7 ud:shrink-0 ud:place-items-center ud:rounded-md ud:bg-accent-soft ud:text-accent-text">
                <Icon className="ud:h-4 ud:w-4" />
              </span>
              <span className="ud:flex ud:min-w-0 ud:flex-col ud:gap-0.5">
                <span className="ud:truncate ud:text-body ud:font-medium ud:text-fg">{title}</span>
                <span className="ud:line-clamp-2 ud:text-footnote ud:text-muted">{p.desc()}</span>
              </span>
            </Card>
          )
        })}
      </div>
    </div>
  )
}
