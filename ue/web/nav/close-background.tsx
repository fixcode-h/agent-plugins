import { Loader2 } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { BgStop } from '../../server/editor-close/bg-stop.ts'
import type { SaveOutcome } from '../../server/safety/save.ts'
import { ppost } from '../api.ts'
import { reloadDirty } from '../asset-dirty/store.ts'
import { useUe } from '../ctx.tsx'
import { h, t } from '../host.ts'

type Ask =
  /** 里面有没保存的 */
  | { kind: 'unsaved'; packages: string[] }
  /** 点了保存，但有蓝图编不过，一个都没存 */
  | { kind: 'blocked'; packages: string[]; message: string }
  /** 问不到（卡死、停在断点）或关了没退 */
  | { kind: 'unknown'; reason: string }

/**
 * 关后台编辑器：没法马上关时弹框，三种情况都给出路（后台编辑器没有窗口，不像前台那样自己会弹框问）。
 * 保存直接存到后台编辑器那个进程里（target 写明 background）：以前叫人去「当前修改」里存，前台编辑器开着时
 * 那里列的是前台的，只有后台时列表又不刷新，想留下改动却没有路，只剩「丢掉」。
 * stop 是关它的那个请求（目标行的小块、移除项目共用），closed 是关好以后做什么，
 * gone 是它已经不在跑了（弹着框的时候自己退了、被别处关了）
 */
export function useCloseBackground(stop: (discard: boolean) => Promise<BgStop>, closed: () => void, gone = false) {
  const { project, reload, reloadBadges } = useUe()
  const [ask, setAsk] = useState<Ask>()
  const [error, setError] = useState('')
  /** 正在做的那个按钮 */
  const [busy, setBusy] = useState('')
  // 保存、编译可能要几分钟，中途可以点取消：之后那次的结果不再接着关，只把没办成的原因说一声
  const turn = useRef(0)

  const cancel = () => {
    turn.current++
    setAsk(undefined)
    setBusy('')
  }
  useEffect(() => {
    // 没有东西可关了：框留着的话，下次再启动后台编辑器时会带着上次那份清单自己弹出来
    if (!gone) return
    turn.current++
    setAsk(undefined)
    setBusy('')
  }, [gone])
  /** fn 返回真是已经关好了（closed 里自己会刷新或换页），没关成的在这里刷新一次状态 */
  const act = async (key: string, fn: (live: () => boolean) => Promise<boolean>) => {
    const mine = ++turn.current
    const live = () => mine === turn.current
    setBusy(key)
    setError('')
    let done = false
    try {
      done = await fn(live)
    } catch (e) {
      // 弹框开着就写在框里（原因常常好几行，还要接着选）；没有框就照常弹提示
      if (live() && ask) setError((e as Error).message)
      else h().toast.error((e as Error).message)
    }
    if (live()) setBusy('')
    if (!done) reload()
  }
  const close = async (discard: boolean, live: () => boolean) => {
    const r = await stop(discard)
    if (r.ok) {
      setAsk(undefined)
      closed()
      return true
    }
    // 等的时候点了取消：不再把框弹回来
    if (!live()) return false
    if ('unknown' in r) setAsk({ kind: 'unknown', reason: r.reason })
    else {
      setAsk({ kind: 'unsaved', packages: r.unsaved })
      // 资源页的「当前修改」只在个数变了时重读，这里已经知道有没保存的，顺手让它读一次
      reloadDirty()
    }
    return false
  }
  const force = () => act('discard', (live) => close(true, live))
  const save = (packages: string[], compile: boolean) =>
    act('save', async (live) => {
      const r = await ppost<SaveOutcome>(project.id, 'assets/save', {
        packages,
        compile,
        target: { instance: 'background' },
      })
      if (r.state === 'blocked') {
        if (live()) setAsk({ kind: 'blocked', packages, message: r.message })
        else h().toast.error(r.message)
        return false
      }
      reloadDirty()
      reloadBadges()
      // 只有真存好了才接着关；关之前服务端会再看一遍，还有没保存的（存的时候又弄脏了别的）会重新列出来
      return live() && r.state === 'saved' ? close(false, live) : false
    })

  const { Modal, Button } = h().ui
  const spin = (key: string) => busy === key && <Loader2 className="ue:h-3.5 ue:w-3.5 ue:animate-spin" />
  const list = 'ue:max-h-64 ue:overflow-y-auto ue:text-footnote'
  const dialog = (
    <Modal
      open={!!ask}
      onOpenChange={(o: boolean) => !o && cancel()}
      title={
        ask?.kind === 'unknown'
          ? t('后台编辑器没有回应，要强制关闭吗？')
          : ask?.kind === 'blocked'
            ? t('有蓝图编不过，没有保存')
            : t('后台编辑器里有 {n} 个资源没保存，还要关吗？', { n: ask?.packages.length ?? 0 })
      }
      size="sm"
      footer={
        <>
          <Button variant="secondary" onClick={cancel}>
            {t('取消')}
          </Button>
          <Button variant="danger" disabled={!!busy} onClick={() => void force()}>
            {spin('discard')}
            {ask?.kind === 'unknown' ? t('强制关闭') : t('丢掉改动并关闭')}
          </Button>
          {ask && ask.kind !== 'unknown' && (
            <Button disabled={!!busy} onClick={() => void save(ask.packages, ask.kind === 'unsaved')}>
              {spin('save')}
              {ask.kind === 'blocked' ? t('照样保存并关闭') : t('保存并关闭')}
            </Button>
          )}
        </>
      }
    >
      <div className="ue:text-body ue:leading-relaxed ue:text-fg">
        {ask?.kind === 'unsaved' && (
          <ul className={h().cn(list, 'ue:flex ue:flex-col ue:gap-1 ue:font-mono')}>
            {ask.packages.map((x) => (
              <li key={x} className="ue:break-all">
                {x}
              </li>
            ))}
          </ul>
        )}
        {ask && ask.kind !== 'unsaved' && (
          <p className={h().cn(list, 'ue:whitespace-pre-wrap ue:break-all')}>
            {ask.kind === 'blocked' ? ask.message : ask.reason}
          </p>
        )}
        <p className="ue:mt-2 ue:text-footnote ue:text-subtle">
          {ask?.kind === 'unknown'
            ? t('可能只是在忙，可以先取消、过一会儿再关。强制关闭直接结束进程，里面没保存的改动会丢。')
            : ask?.kind === 'blocked'
              ? t('照样保存会把编不过的蓝图也写进文件。')
              : project.vcs === 'p4'
                ? t('保存前先编译，编不过会先问你；P4 签出进默认变更列表，不会提交。')
                : t('保存前先编译，编不过会先问你。')}
        </p>
        {error && <p className={h().cn(list, 'ue:mt-2 ue:whitespace-pre-wrap ue:break-all ue:text-danger')}>{error}</p>}
      </div>
    </Modal>
  )
  return { busy: !!busy, close: () => void act('stop', (live) => close(false, live)), dialog }
}
