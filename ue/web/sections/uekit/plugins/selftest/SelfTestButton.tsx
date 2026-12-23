import { ClipboardCheck, Copy, Loader2, Sparkles } from 'lucide-react'
import { useRef, useState } from 'react'
import { copyText } from '@panel/web/src/components/ui/item-menu'
import { op } from '../../../../api.ts'
import { useUe } from '../../../../ctx.tsx'
import { h, t } from '../../../../host.ts'
import { useGtAgentChat } from '../../gt-author/useGtAgentChat.tsx'
import { GtBatchBar, type GtBatch } from '../../GtBatch.tsx'
import { loadJob } from '../../gt-run/types.ts'
import { useExtEvents } from '../../ListCol.tsx'
import { registerCardTool, type CardToolProps } from '../card-tools.ts'
import { satisfies } from '../model.ts'
import { SELFTEST_MIN, selfTestPrompt, selfTestText } from './selftest-text.ts'

/**
 * GameTest 卡片上的「自测」：一键跑插件自带的自测场景（gt.run selftest，场景在插件目录 SelfTest/ 下、不进项目），
 * 用来确认 GameTest 在这个项目、这个引擎上能正常点、等、乱点。进度和结果走 gt.job 推送（不轮询），
 * 弹窗里按批量运行条（GtBatchBar）显示；跑完能复制结果、没全过时交给「游戏测试」角色看
 */
function SelfTestButton({ view, live }: CardToolProps) {
  const { project, go } = useUe()
  const { ui, toast } = h()
  const agent = useGtAgentChat()
  const [batch, setBatch] = useState<GtBatch>()
  const [open, setOpen] = useState(false)
  const [starting, setStarting] = useState(false)
  const id = useRef('')
  const version = view.installed?.version
  const supported = satisfies(version, SELFTEST_MIN)

  // 只认自己起的这一批：GameTest 页同时在跑别的批量时不串
  const take = (b: GtBatch | undefined) => b && b.id === id.current && setBatch(b)
  /** 推送断过：自测可能已经跑完了。UE 只留最近一批，之后又跑了别的、UE 重启过就问不到结果了，不能一直转着等 */
  const catchUp = (b: GtBatch | undefined) => {
    if (b?.id === id.current) return setBatch(b)
    setBatch(undefined)
    toast.error(t('断开期间自测已经结束，拿不到结果了：到 GameTest 页「最近运行」里看，或再跑一次'))
  }
  useExtEvents(
    project.id,
    (e) => e.event === 'gt.job' && take((e as { batch?: GtBatch }).batch),
    () =>
      batch?.active &&
      void loadJob(project.id, 1)
        .then((j) => catchUp(j.batch))
        .catch(() => undefined),
  )

  const start = async () => {
    setStarting(true)
    try {
      const r = await op<{ batchId: string; scenarios: number }>(project.id, 'gt.run', { selftest: true })
      id.current = r.batchId
      // 推送可能比返回先到：已经有这一批的进度就留着
      setBatch((old) =>
        old?.id === r.batchId
          ? old
          : { id: r.batchId, label: t('GameTest 自测'), active: true, total: r.scenarios, passed: 0, failed: 0 },
      )
      setOpen(true)
    } catch (x) {
      toast.error((x as Error).message)
    } finally {
      setStarting(false)
    }
  }
  const stop = () => void op(project.id, 'gt.stop').catch((x: Error) => toast.error(x.message))

  const why = !supported
    ? t('要 GameTest 2.13.0 起，先升级')
    : !live
      ? t('编辑器没连着：先打开编辑器')
      : t('跑 GameTest 自带的自测场景，确认点击、等待、乱点在这个项目里都正常')
  const done = batch && !batch.active
  const allPassed = done && batch.failed === 0 && !batch.blocked && !batch.aborted
  return (
    <>
      <ui.Button
        size="sm"
        variant="secondary"
        title={why}
        disabled={!supported || !live || starting || !!batch?.active}
        onClick={() => (batch?.active ? setOpen(true) : void start())}
      >
        {starting || batch?.active ? (
          <Loader2 className="ue:h-3.5 ue:w-3.5 ue:animate-spin" />
        ) : (
          <ClipboardCheck className="ue:h-3.5 ue:w-3.5" />
        )}
        {t('自测')}
      </ui.Button>
      {batch && !batch.active && !open && (
        <button
          type="button"
          onClick={() => setOpen(true)}
          className={`ue:cursor-pointer ue:text-footnote ue:hover:underline ${allPassed ? 'ue:text-success' : 'ue:text-danger'}`}
        >
          {allPassed ? t('自测通过') : t('自测没全过')}
        </button>
      )}
      {open && batch && (
        <ui.Modal
          open
          onOpenChange={(o: boolean) => !o && setOpen(false)}
          title={t('GameTest 自测')}
          footer={
            <>
              {done && agent.available && !allPassed && (
                <ui.Button size="sm" variant="secondary" onClick={() => agent.start(selfTestPrompt(batch, version))}>
                  <Sparkles className="ue:h-3.5 ue:w-3.5" /> {t('让 Agent 看')}
                </ui.Button>
              )}
              {done && (
                <ui.Button size="sm" variant="secondary" onClick={() => copyText(selfTestText(batch, version))}>
                  <Copy className="ue:h-3.5 ue:w-3.5" /> {t('复制结果')}
                </ui.Button>
              )}
              <ui.Button size="sm" variant="secondary" onClick={() => setOpen(false)}>
                {t('关闭')}
              </ui.Button>
            </>
          }
        >
          <div className="ue:flex ue:max-h-[60vh] ue:min-h-0 ue:flex-col ue:gap-2" data-gt-selftest>
            <p className="ue:text-footnote ue:text-subtle">
              {t(
                '场景在 GameTest 插件目录的 SelfTest/ 里，不写进项目；会自己打开一个测试界面、跑完关掉。点一行到 GameTest 页看',
              )}
            </p>
            <div className="ue:flex ue:min-h-0 ue:flex-col ue:overflow-hidden ue:rounded-(--c-row-radius) ue:border ue:border-line">
              <GtBatchBar batch={batch} onStop={stop} onOpen={() => go('gametest')} />
            </div>
          </div>
          {agent.dialog}
        </ui.Modal>
      )}
    </>
  )
}

registerCardTool('GameTest', SelfTestButton)
