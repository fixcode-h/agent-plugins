import { Camera, Maximize2 } from 'lucide-react'
import { useState } from 'react'
import { op, useAction } from '../../api.ts'
import { useUe } from '../../ctx.tsx'
import { h, t } from '../../host.ts'
import { ShotDialog } from '../../Shot.tsx'
import { ErrorText } from '../../ui.tsx'
import { BarAction, FoldCard } from '../FoldCard.tsx'
import type { BlockProps } from '../blocks.ts'

/**
 * 视口：截一张目标世界的视口放在右栏（对话里看效果用），折起时一行写最近什么时候截的；
 * 「放大」打开 UE 页同一个截视口浮层（能重截、存文件）。UE 没在跑时整块不占地方
 */
export function ViewportBlock({ open, onToggle }: BlockProps) {
  const { project, target, state } = useUe()
  const { cn } = h()
  const { busy, run } = useAction()
  const [shot, setShot] = useState<{ png: string; world: string; at: number }>()
  const [error, setError] = useState('')
  const [big, setBig] = useState(false)
  const live = (state?.instances ?? []).some((i) => i.kind !== 'background' && i.online)
  if (!live) return null
  const capture = () =>
    run('shot', async () => {
      setError('')
      try {
        const r = await op<{ png: string; world: string }>(project.id, 'screenshot', { maxWidth: 960 }, target, 20000)
        setShot({ ...r, at: Date.now() })
        if (!open) onToggle()
      } catch (e) {
        setError((e as Error).message)
      }
    })
  const when = shot ? new Date(shot.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : ''
  return (
    <FoldCard
      icon={Camera}
      title={t('视口')}
      summary={shot ? t('{when} 截过一张', { when }) : t('点「截视口」截一张')}
      open={open}
      onToggle={onToggle}
      actions={
        <>
          <BarAction icon={Camera} label={t('截视口')} disabled={busy === 'shot'} onClick={() => void capture()} />
          {shot && <BarAction icon={Maximize2} title={t('放大')} onClick={() => setBig(true)} />}
        </>
      }
    >
      <div className="ue:p-3">
        <ErrorText>{error}</ErrorText>
        {shot ? (
          <button type="button" className="ue:block ue:w-full ue:cursor-zoom-in" onClick={() => setBig(true)}>
            <img
              src={`data:image/png;base64,${shot.png}`}
              alt={shot.world}
              className={cn('ue:w-full ue:rounded-md ue:border ue:border-line', busy === 'shot' && 'ue:opacity-60')}
            />
          </button>
        ) : (
          !error && (
            <p className="ue:text-footnote ue:text-subtle">{t('还没截过。截的是当前目标世界的视口（含界面）')}</p>
          )
        )}
      </div>
      {big && <ShotDialog onClose={() => setBig(false)} />}
    </FoldCard>
  )
}
