import { FileClock, Loader2 } from 'lucide-react'
import { useEffect, useState } from 'react'
import { UnifiedDiff } from '@panel/web/src/components/ui/UnifiedDiff'
import { ppost } from '../../../api.ts'
import { h, t } from '../../../host.ts'
import { ErrorText } from '../../../ui.tsx'
import type { GtSnapshot } from '../gt-run/types.ts'

type FileState = 'same' | 'changed' | 'missing'

const STATE: Record<FileState, () => string> = {
  same: () => t('和现在一样'),
  changed: () => t('之后改过'),
  missing: () => t('现在没有了'),
}

/**
 * 报告里的「这次跑的脚本」（GameTest 2.15.0 的脚本快照）：开跑那一刻的场景、被 call 的子脚本、运行设置都留了一份，
 * 场景放在版本管理外也能看出「这次跑的是哪一版、之后改了什么」。一行说明有几份、改过几份；点开列每个文件，
 * 改过的能看「快照 → 现在」的差异（碰杯复盘 O14：评审拼不出旧版，核对不了重构有没有降低严格度）
 */
export function SnapshotLine({ project, snapshot }: { project: string; snapshot: GtSnapshot }) {
  const { cn, ui } = h()
  const [states, setStates] = useState<Record<string, FileState>>()
  const [open, setOpen] = useState(false)
  const [view, setView] = useState<string>()
  useEffect(() => {
    let off = false
    ppost<{ files: { path: string; state: FileState }[] }>(project, 'ext/gt/snapshot', {
      action: 'list',
      dir: snapshot.dir,
      files: snapshot.files,
    })
      .then((r) => !off && setStates(Object.fromEntries(r.files.map((f) => [f.path, f.state]))))
      // 读不到现在的文件（编辑器没开不影响，这里只读磁盘）就不标状态，快照本身照样列
      .catch(() => !off && setStates({}))
    return () => {
      off = true
    }
  }, [project, snapshot])
  const changed = snapshot.files.filter((f) => states?.[f.path] && states[f.path] !== 'same').length
  return (
    <div className="ue:px-3.5 ue:pt-2 ue:pb-2 ue:text-caption" data-gt-snapshot={snapshot.files.length}>
      <button
        type="button"
        className="ue:flex ue:min-w-0 ue:items-center ue:gap-1.5 ue:text-subtle ue:hover:text-fg"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
      >
        <FileClock className="ue:h-3.5 ue:w-3.5 ue:shrink-0" />
        <span className="ue:truncate">
          {t('这次跑的脚本留了快照：{n} 个文件', { n: snapshot.files.length })}
          {states && (changed ? t('，{n} 个之后改过', { n: changed }) : t('，都和现在一样'))}
        </span>
      </button>
      {open && (
        <ul className="ue:mt-1 ue:flex ue:flex-col ue:gap-0.5 ue:pl-5">
          {snapshot.files.map((f) => {
            const st = states?.[f.path]
            return (
              <li key={f.path} className="ue:flex ue:min-w-0 ue:items-center ue:gap-2">
                <span className="ue:min-w-0 ue:truncate ue:font-mono ue:text-fg" title={f.path}>
                  {f.path}
                </span>
                {st && (
                  <span className={cn('ue:shrink-0', st === 'same' ? 'ue:text-subtle' : 'ue:text-warning')}>
                    {STATE[st]()}
                  </span>
                )}
                {st && st !== 'same' && (
                  <ui.Button variant="link" onClick={() => setView(f.path)}>
                    {t('看改动')}
                  </ui.Button>
                )}
              </li>
            )
          })}
          {snapshot.skipped?.map((s) => (
            <li key={s} className="ue:text-subtle">
              {s}
            </li>
          ))}
        </ul>
      )}
      {view && <SnapshotDiff project={project} dir={snapshot.dir} file={view} onClose={() => setView(undefined)} />}
    </div>
  )
}

/** 一个文件「快照 → 现在」的差异弹窗 */
function SnapshotDiff({
  project,
  dir,
  file,
  onClose,
}: {
  project: string
  dir: string
  file: string
  onClose: () => void
}) {
  const { ui } = h()
  const [d, setD] = useState<{ diff: string; missing?: boolean }>()
  const [error, setError] = useState('')
  useEffect(() => {
    let off = false
    ppost<{ diff: string; missing?: boolean }>(project, 'ext/gt/snapshot', { action: 'diff', dir, path: file })
      .then((r) => !off && setD(r))
      .catch((e: Error) => !off && setError(e.message))
    return () => {
      off = true
    }
  }, [project, dir, file])
  return (
    <ui.Modal
      open
      size="lg"
      onOpenChange={(o: boolean) => !o && onClose()}
      title={t('这次跑的版本 → 现在：{file}', { file })}
    >
      {error ? (
        <ErrorText>{error}</ErrorText>
      ) : !d ? (
        <Loader2 className="ue:h-4 ue:w-4 ue:animate-spin ue:text-subtle" />
      ) : (
        <div className="ue:flex ue:flex-col ue:gap-2">
          {d.missing && <p className="ue:text-footnote ue:text-warning">{t('这个文件现在没有了（被删或改名）')}</p>}
          {d.diff ? (
            <UnifiedDiff diff={d.diff} file={file} />
          ) : (
            <p className="ue:text-footnote ue:text-subtle">{t('和现在一样')}</p>
          )}
        </div>
      )}
    </ui.Modal>
  )
}
