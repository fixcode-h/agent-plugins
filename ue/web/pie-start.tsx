import { useEffect, useState } from 'react'
import { op, useAction } from './api.ts'
import { useUe } from './ctx.tsx'
import { t } from './host.ts'
import { piePending } from './launch.ts'
import { Confirm } from './ui.tsx'

interface PieArgs {
  players: number
  netMode: string
}

/** 开 PIE 失败时 UE 说有哪些蓝图编不过（UELink 2.29 起）；别的失败、旧版都是空的 */
export const brokenOf = (e: unknown) =>
  (e as { body?: { brokenBlueprints?: string[] } } | undefined)?.body?.brokenBlueprints ?? []

/**
 * 开 PIE（概览、对话右栏、连接胶囊、启动编辑器后自动开都走这里）：有蓝图编不过时 UE 不启动，
 * 列出来问是先去修还是照样启动。用的地方自己挂 dialog
 */
export function usePieStart() {
  const { project, reload, go } = useUe()
  const { busy, run } = useAction()
  const [blocked, setBlocked] = useState<{ args: PieArgs; paths: string[] } | null>(null)
  // 单独记开没开：关的时候内容留着，不然收起的那一下标题会闪成「0 个」
  const [open, setOpen] = useState(false)
  const start = (args: PieArgs, force = false) =>
    run('pie', async () => {
      setOpen(false)
      try {
        await op(project.id, 'pie', { action: 'start', ...args, ...(force ? { force } : {}) }, { instance: 'editor' })
      } catch (e) {
        const paths = brokenOf(e)
        if (!paths.length) throw e
        setBlocked({ args, paths })
        return setOpen(true)
      }
      setTimeout(reload, 800)
    })
  const fix = (path: string) => {
    setOpen(false)
    go('assets', path)
  }
  const dialog = (
    <Confirm
      open={open}
      title={t('有 {n} 个蓝图编不过，没有启动 PIE', { n: blocked?.paths.length ?? 0 })}
      other={{ text: t('先去修'), onClick: () => blocked && fix(blocked.paths[0]) }}
      okText={t('照样启动')}
      onOk={() => blocked && void start(blocked.args, true)}
      onCancel={() => setOpen(false)}
    >
      <p className="ue:text-footnote ue:text-muted">
        {t('照样启动的话，这几个蓝图的逻辑可能跑不对。点一个打开它的蓝图页看错误：')}
      </p>
      <ul className="ue:mt-2 ue:flex ue:max-h-64 ue:flex-col ue:gap-1 ue:overflow-y-auto">
        {blocked?.paths.map((p) => (
          <li key={p}>
            <button
              type="button"
              title={p}
              onClick={() => fix(p)}
              className="ue:cursor-pointer ue:text-left ue:font-mono ue:text-footnote ue:break-all ue:text-accent-text ue:hover:underline"
            >
              {p.split('.')[0]}
            </button>
          </li>
        ))}
      </ul>
    </Confirm>
  )
  return { busy: busy === 'pie', start, dialog }
}

/** 挂在 UE 页上：等到编辑器连上、还没在 PIE，就把排着的 PIE 开起来；开不了原样报错，有蓝图编不过时弹返回的那个确认 */
export function usePendingPie() {
  const { project, state } = useUe()
  const { start, dialog } = usePieStart()
  const editor = state?.instances.find((i) => i.kind === 'editor' && i.online)
  const ready = !!editor && !editor.worlds.some((w) => w.type === 'PIE')
  useEffect(() => {
    if (!ready || !piePending.has(project.id)) return
    piePending.delete(project.id)
    void start({ players: 1, netMode: 'standalone' })
    // 只在「编辑器刚连上」这一刻触发一次
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, project.id])
  return dialog
}
