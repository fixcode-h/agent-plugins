// 截帧弹窗右栏的「画面增强」：选增强方式（FFmpeg 放大锐化 / 去噪点），处理勾选的帧。
// 以前还能选面板本机 ComfyUI 的画质工作流，面板 2026-12-10 删掉 ComfyUI 后只剩 FFmpeg。
import { Loader2, Sparkles } from 'lucide-react'
import type { EnhanceMethod } from '@shared/video'
import { t } from '@shared/i18n'
import { Button } from '@/components/ui/button'
import { Select } from '@/components/ui/input'

export function EnhanceBar(p: {
  methods: EnhanceMethod[]
  method: string
  onMethod: (id: string) => void
  /** 截帧 / 增强正在跑 */
  busy: boolean
  running: boolean
  frames: number
  chosen: number
  anyEnhanced: boolean
  onEnhance: () => void
  onUnenhance: () => void
}) {
  const cur = p.methods.find((m) => m.id === p.method)
  return (
    <div className="vd:flex vd:flex-col vd:gap-2">
      <Select
        size="sm"
        aria-label={t('增强方式')}
        value={p.method}
        onChange={(e) => p.onMethod(e.target.value)}
        className="vd:w-full vd:min-w-0"
        options={p.methods.map((m) => ({ value: m.id, label: m.label }))}
      />
      <p className="vd:text-footnote vd:leading-relaxed vd:text-subtle">
        {`${cur?.note ?? ''}${cur?.note ? ' · ' : ''}${t('增强会补出原来没有的细节，读文字、数字以原图为准')}`}
      </p>
      <div className="vd:flex vd:items-center vd:gap-1.5">
        <Button
          variant="secondary"
          size="sm"
          className="vd:flex-1"
          disabled={p.busy || !p.chosen}
          onClick={p.onEnhance}
          title={!p.frames ? t('先截几帧再增强') : !p.chosen ? t('先勾选要处理的帧') : undefined}
        >
          {p.running ? (
            <Loader2 className="vd:h-3.5 vd:w-3.5 vd:animate-spin" />
          ) : (
            <Sparkles className="vd:h-3.5 vd:w-3.5" />
          )}
          {t('处理选中的帧（{n}）', { n: p.chosen })}
        </Button>
        {p.anyEnhanced && (
          <Button variant="ghost" size="sm" disabled={p.busy} onClick={p.onUnenhance}>
            {t('去掉增强')}
          </Button>
        )}
      </div>
    </div>
  )
}
