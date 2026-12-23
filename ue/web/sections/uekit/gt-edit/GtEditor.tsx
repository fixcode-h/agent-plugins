import {
  ChevronRight,
  Copy,
  Download,
  Loader2,
  PlayCircle,
  ScanSearch,
  Sparkles,
  TriangleAlert,
  Undo2,
} from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  getAt,
  isBlock,
  type GtPath,
  type GtRef,
  type GtScript,
  type GtStep,
} from '../../../../shared/gt-script/index.ts'
import { op, ppost } from '../../../api.ts'
import { h, t } from '../../../host.ts'
import { ErrorText, fmtTime } from '../../../ui.tsx'
import type { MenuItem } from '@panel/web/src/components/ui/item-menu'
import { PANE_FIXED, SplitHandle, usePane } from '@panel/web/src/components/ui/split-pane'
import { useApis } from '../gt-api/model.ts'
import { RunControls } from '../gt-debug/RunControls.tsx'
import { RunPanel, type RunTab } from '../gt-debug/RunPanel.tsx'
import { RunParams } from '../gt-debug/RunParams.tsx'
import { useDebug } from '../gt-debug/use-debug.ts'
import { useStepTry } from '../gt-debug/use-step-try.ts'
import { stepKey } from '../gt-flow/step-key.ts'
import { guardsSupported, GUARD_MIN_VERSION } from '../gt-guards/model.ts'
import type { CmdCtx } from './commands.ts'
import { EditContext } from './ctx.ts'
import { EditorHeader, type Crumb } from './EditorHeader.tsx'
import { useScope } from './use-scope.ts'
import { Inspector } from './Inspector.tsx'
import { useRecordHere } from './record-here.ts'
import { useTidyHere } from './tidy-here.ts'
import { PaletteGrid } from './rail/PaletteGrid.tsx'
import { useObjCheck } from './obj-check.tsx'
import { copyScenarioJson, downloadScenarioJson } from '../gt-export.ts'
import type { GtHistoryRun } from '../gt-step-history.ts'
import { GtStepHistory } from '../GtStepHistory.tsx'
import { loadReport, type GtRunSummary, type GtStep as LastStep } from '../gt-run/types.ts'
import { lastRunMarks, type LastRunMarks } from '../gt-flow/last-run.ts'
import { LookObj } from '../gt-debug/LookObj.tsx'
import { useFixApply } from '../gt-debug/use-fix-apply.ts'
import { RunBanner, type EditRun } from './RunBanner.tsx'
import { LibDriftBar } from '../gt-objects/LibDriftBar.tsx'
import { usePublishOpenScript } from '../gt-objects/open-script.ts'
import { ScriptSettings } from './ScriptSettings.tsx'
import { useRefGate } from '../gt-ref/gate.tsx'
import { useScript } from './use-script.ts'
import { allViews, type ViewDef } from './views.ts'
import { OUTCOME_LABEL, OUTCOME_TEXT, OutcomeIcon, outcomeOfRun } from '../gt-run/outcome.tsx'

/** 编辑页记住上次用的视图（每个人自己的习惯，存浏览器） */
const VIEW_KEY = 'ue.gt.editView'
const readView = () => {
  try {
    // 默认流程图（定稿第 9 节、效果图 1）；用过别的视图就记住
    return localStorage.getItem(VIEW_KEY) ?? 'flow'
  } catch {
    return 'flow'
  }
}

/** 场景库里的一项（GameTest 页的场景列表） */
export interface EditScenario {
  name: string
  relativePath: string
  steps: number
  tags?: string[]
  revision?: number
}

/**
 * 场景编辑页（定稿第 9 节、效果图 1）：进 GameTest 就是它（2026-11-19 起没有单独的运行结果页）。
 * 上面一条顶栏（面包屑、编写 / 录制、视图切换、目标、保存、⋯、试节点、运行），中间是视图（左上角一枚上次运行的结果），
 * 右栏「检查器 / 运行」两页、能拖边调宽并记住；场景库和节点面板在 UE 页的二级栏里（节点面板由 GameTest 页给一个位置，
 * 这里用 portal 画进去，和画布共用同一份脚本）。在跑这个脚本时顶栏下面多一条运行横条。
 * 视图来自视图注册表，块的样子来自块 UI 注册表，节点面板来自面板格子注册表，这里只管把它们拼起来、读写文件
 */
export function GtEditor({
  project,
  root,
  scenario,
  live,
  gtVersion,
  onSaved,
  onRecord,
  onRecordHere,
  onRun,
  run,
  paletteHost,
  paletteQuery = '',
  onFolder,
  more = [],
  runExtra,
  openRun,
  lastRun,
  onDirty,
  callers,
  onOpenCall,
}: {
  /** 从别的脚本的「调用脚本」双击进来的：调用方一层一层，点了回去 */
  callers?: Crumb[]
  /** 双击「调用脚本」节点：打开被调用的脚本（script 是相对场景根、不带 .json 的路径） */
  onOpenCall?: (script: string) => void
  project: string
  /** 场景根的绝对路径 */
  root: string
  scenario: EditScenario
  live: boolean
  gtVersion?: string
  onSaved: () => void
  /** 开始录制（录成新脚本，放在这个脚本的文件夹里） */
  onRecord?: () => void
  /** 从选中这一步后面接着录（GameTest 1.10.0）：after 是步骤 id；不给时菜单项灰掉 */
  onRecordHere?: (after?: string) => Promise<void> | void
  /**
   * 跑这个脚本：不给 from 跑整个文件，给了就用编辑中的数据从第 index 步跑到底（旧版 GameTest 用）；
   * extra 是调试参数（params、from / to 步骤 id、breakpoints），并进 gt.run
   */
  onRun?: (from?: { doc: GtScript; index: number }, extra?: Record<string, unknown>) => void
  /** 正在跑这个脚本时的进度 */
  run?: EditRun
  /** 二级栏「节点」页签给的位置：节点面板画进去 */
  paletteHost?: HTMLElement | null
  /** 二级栏的搜索词（节点页签时筛节点） */
  paletteQuery?: string
  /** 面包屑里点了文件夹 */
  onFolder?: (folder: string) => void
  /** 顶栏「⋯」里接在后面的（运行设置、接口库、条目规则） */
  more?: (MenuItem | false | undefined)[]
  /** 「运行」下拉里接在后面的（全部照做、批量运行） */
  runExtra?: (MenuItem | false | undefined)[]
  /** 左栏「最近运行」里点的那次：右栏切到运行面板看它的报告 */
  openRun?: { runId: string; n: number }
  /** 这个脚本最近一次运行（画布左上角的结果） */
  lastRun?: GtRunSummary
  /** 有没有没存的改动（换脚本前外面要先问一句） */
  onDirty?: (dirty: boolean) => void
}) {
  const { ui } = h()
  const s = useScript({ project, root, path: scenario.relativePath })
  // 旧格式脚本、旧版 GameTest 时只读，顶上写原因（旧格式不迁移，按新写法重写）
  const gate = useRefGate({ base: s.base, gtVersion })
  const apply: typeof s.apply = gate.locked
    ? () => {
        h().toast.error(gate.reason)
        return false
      }
    : s.apply
  const scope = useScope(s.doc, s.selected, s.select)
  usePublishOpenScript(scenario.relativePath, s.doc, apply, gate.locked)
  // 对象块里改命名对象：改脚本 objects 里那一条，用到它的步骤都跟着变
  const setObject = (name: string, ref: GtRef) =>
    s.doc && apply({ ...s.doc, objects: { ...(s.doc.objects ?? {}), [name]: ref } })
  const apis = useApis(project, root, live)
  const [aliases, setAliases] = useState<string[]>([])
  const [view, setView] = useState(readView)
  // 右栏一层页签（全面审视 U2）：检查器 · 这一步 · 报告 · 历史。开跑时、左栏点了某次运行时自动切到报告，跑完留着看
  const [side, setSide] = useState<'inspect' | RunTab>(openRun ? 'report' : 'inspect')
  const views = allViews()
  const View = (views.find((v) => v.id === view) ?? views[0]).Component
  // 右栏宽度：拖边调整，记在本机（用户 2026-11-19：分栏都能拖、记住）
  const aside = usePane('gt-edit-aside', '380px', 300)
  const asideRef = useRef<HTMLElement>(null)
  useEffect(() => {
    if (openRun) setSide('report')
  }, [openRun])
  useEffect(() => onDirty?.(s.dirty), [s.dirty, onDirty])
  // 画布左上角「看报告」点的那次（每点一次 n 换一个，同一次再点也切过来）
  const [reportReq, setReportReq] = useState<{ runId: string; n: number }>()

  useEffect(() => {
    void ppost<{ vars: Record<string, unknown> }>(project, 'ext/gt/aliases', { root })
      .then((r) => setAliases(Object.keys(r.vars)))
      .catch(() => setAliases([]))
  }, [project, root])

  // 只做这一步：结果在右栏「运行 → 这一步」页（分析文档 B1、B2）
  const stepTry = useStepTry(project, s.doc, !live)
  const [stepTab, setStepTab] = useState(0)
  const runTry = stepTry.run
  const tryStep = useCallback(
    async (path: GtPath) => {
      const step = s.doc && (getAt(s.doc, path) as GtStep | undefined)
      if (!step) return
      setSide('step')
      setStepTab((n) => n + 1)
      await runTry(path, step)
    },
    [s.doc, runTry],
  )

  const save = async () => {
    await s.save()
    onSaved()
  }
  const setViewKept = (v: string) => {
    setView(v)
    try {
      localStorage.setItem(VIEW_KEY, v)
    } catch {
      // 存不了就每次从流程图开始
    }
  }
  const old = !!gtVersion && !guardsSupported(gtVersion)
  // 跑之前先存盘：UE 跑的是磁盘上的文件（断点、从哪到哪按步骤 id，存了才有 id）
  const debug = useDebug({
    project,
    root,
    scenario: scenario.relativePath,
    doc: s.doc,
    start:
      onRun &&
      ((extra) =>
        void (async () => {
          if (s.dirty) await save()
          onRun(undefined, extra)
        })()),
  })
  useEffect(() => {
    if (debug.flow.active) setSide('report')
  }, [debug.flow.active])
  const onFix = useFixApply(s.doc, (d, what) => apply(d, what), debug.run)
  // 这个脚本最近 10 次运行（gt.history，跨编辑器会话）：运行面板的「历史」页、检查器里这一步的「最近几次」；
  // 旧 GameTest 没有这个操作时是 undefined。跑完一次（lastRun 换了）重拉
  const [history, setHistory] = useState<GtHistoryRun[]>()
  useEffect(() => {
    let off = false
    op<{ runs?: GtHistoryRun[] }>(project, 'gt.history', {
      scenario: scenario.relativePath,
      // history.json 是磁盘文件，直接读，不等编辑器回应（编辑器忙时不卡住历史页）
      disk: true,
    }).then(
      (r) => !off && setHistory(r.runs ?? []),
      () => !off && setHistory(undefined),
    )
    return () => {
      off = true
    }
  }, [project, scenario.relativePath, lastRun?.runId])
  // 上次运行叠到画布上（全面审视 U3）：每步通过 / 失败、用时，段起点胶囊上的小结；读那次的报告，按步骤 id 对。
  // 开跑后换成实时的运行态，跑完再按新报告标
  const [lastMarks, setLastMarks] = useState<LastRunMarks>()
  // 同一份报告按步骤 id 存一份：比图、性能检查器显示上次的图和数字（循环里跑几轮取最后一轮）
  const [lastById, setLastById] = useState<Map<string, LastStep>>()
  const lastRunId = lastRun?.runId
  useEffect(() => {
    setLastMarks(undefined)
    setLastById(undefined)
    if (!lastRunId) return
    let off = false
    loadReport(project, lastRunId, !live).then(
      (rows) => {
        if (off) return
        setLastMarks(lastRunMarks(rows))
        setLastById(new Map(rows.filter((r) => typeof r.id === 'string' && !r.calls?.length).map((r) => [r.id!, r])))
      },
      () => undefined,
    )
    return () => {
      off = true
    }
  }, [project, lastRunId, live])
  const sel = s.selected.length === 1 ? s.selected[0] : undefined
  const selStep = sel && s.doc && (getAt(s.doc, sel) as GtStep | undefined)
  const selKey = selStep && typeof selStep === 'object' ? stepKey(selStep, sel!) : undefined
  const topIndex = sel && sel.length === 2 && sel[0] === 'steps' && typeof sel[1] === 'number' ? sel[1] : undefined
  // 旧版 GameTest 不认 gt.run 的 from：用编辑中的数据从主流程第几步跑（只能选主流程的步）
  const runFrom =
    !onRun || run
      ? undefined
      : old
        ? topIndex !== undefined && s.doc
          ? () => onRun({ doc: s.doc!, index: topIndex })
          : undefined
        : selKey && debug.run
          ? () => debug.run?.({ from: selKey })
          : undefined

  // 整页快捷键：输入框里也要能 Ctrl+S；撤销重做在输入框里交给输入框自己
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey
      if (!mod) return
      const typing = (e.target as HTMLElement)?.closest?.('input, textarea, [contenteditable]')
      if (e.key.toLowerCase() === 's') {
        e.preventDefault()
        if (s.dirty && !s.saving) void save()
      } else if (!typing && e.key.toLowerCase() === 'z') {
        e.preventDefault()
        if (e.shiftKey) s.redo()
        else s.undo()
      } else if (!typing && e.key.toLowerCase() === 'y') {
        e.preventDefault()
        s.redo()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  const onTry = live ? (p: GtPath) => void tryStep(p) : undefined
  const onRecordHereAt = useRecordHere(s, onSaved, live ? onRecordHere : undefined)
  const tidyHere = useTidyHere(s, { project, root, path: scenario.relativePath, name: scenario.name, onSaved })
  const cmdCtx: CmdCtx | undefined = s.doc && {
    doc: s.doc,
    selected: s.selected,
    apply,
    select: s.select,
    onTry,
    onRecordHere: onRecordHereAt,
    onTidy: tidyHere.onTidy,
  }
  const steps = (s.doc?.steps ?? []) as GtStep[]
  const hasBlocks = steps.some((x) => isBlock(x))
  const check = useObjCheck(project, s.doc, (p) => s.select([p]))
  const { tidy } = tidyHere
  const moreItems: (MenuItem | false | undefined)[] = [
    {
      label: t('整理成流程'),
      icon: Sparkles,
      onClick: () => tidy.ask(),
    },
    tidy.hasBackup && { label: t('恢复成原录制'), icon: Undo2, hint: t('整理前的备份'), onClick: tidy.restore },
    {
      label: t('核对所有对象'),
      icon: check.checking ? Loader2 : ScanSearch,
      hint: live ? t('数此刻命中几个，不执行') : t('要先启动编辑器'),
      disabled: !live || check.checking,
      onClick: check.start,
    },
    'sep' as const,
    {
      label: t('复制为 JSON'),
      icon: Copy,
      onClick: () => copyScenarioJson(project, root, scenario.relativePath),
    },
    {
      label: t('导出 JSON'),
      icon: Download,
      onClick: () => downloadScenarioJson(project, root, scenario.relativePath),
    },
    more.some(Boolean) && ('sep' as const),
    ...more,
  ]
  const historyOf = (p: GtPath) =>
    history && (
      <GtStepHistory
        runs={history}
        row={{ key: p.join('.'), slot: p.slice(0, -1).join('.'), i: Number(p[p.length - 1]) }}
        hasBlocks={hasBlocks}
        revision={scenario.revision}
      />
    )

  return (
    <EditContext.Provider
      value={{
        project,
        root,
        path: scenario.relativePath,
        live,
        doc: s.doc,
        apis: apis.items,
        aliases,
        at: s.selected.length === 1 ? s.selected[0] : undefined,
        setObject,
        onCreated: onSaved,
        lastResult: lastById && ((id: string) => lastById.get(id)),
        lastRunId,
      }}
    >
      <div className="ue:flex ue:min-h-0 ue:flex-1 ue:flex-col">
        <EditorHeader
          name={scenario.name}
          folder={scenario.relativePath.split('/').slice(0, -1).join('/')}
          recorded={(scenario.tags ?? []).includes('recorded')}
          onFolder={onFolder}
          more={moreItems}
          runExtra={runExtra}
          lastRun={
            lastRun &&
            !run && (
              <LastRunChip
                run={lastRun}
                onOpen={() => {
                  setSide('report')
                  setReportReq({ runId: lastRun.runId, n: Date.now() })
                }}
              />
            )
          }
          onRecord={onRecord}
          dirty={s.dirty}
          saving={s.saving}
          onSave={() => void save()}
          onRun={debug.run && !run ? () => debug.run?.() : undefined}
          onRunFrom={runFrom}
          onRunTo={!old && !run && selKey && debug.run ? () => debug.run?.({ to: selKey }) : undefined}
          running={!!run}
          callers={callers}
          scopes={scope.crumbs}
          onRoot={scope.path ? scope.root : undefined}
        />
        {run && (
          <RunBanner run={run} paused={debug.flow.paused}>
            {debug.flow.paused && (
              <LookObj project={project} objects={(s.doc?.objects ?? {}) as Record<string, unknown>} />
            )}
            {!old && <RunControls debug={debug} />}
          </RunBanner>
        )}
        {old && (
          <p className="ue:flex ue:items-center ue:gap-1.5 ue:border-b ue:border-line ue:bg-warning/8 ue:px-4 ue:py-1.5 ue:text-footnote ue:text-warning">
            <TriangleAlert className="ue:h-3.5 ue:w-3.5 ue:shrink-0" />
            {t('装着的 GameTest {v} 还不认块、条件和守护：可以先编辑，跑之前到「UE 插件」页升级到 {m} 以上', {
              v: gtVersion,
              m: GUARD_MIN_VERSION,
            })}
          </p>
        )}
        {gate.banner}
        <LibDriftBar project={project} doc={s.doc} apply={(d) => apply(d)} readOnly={gate.locked} />
        {check.banner}
        {s.error ? (
          <div className="ue:p-4">
            <ErrorText>{s.error}</ErrorText>
          </div>
        ) : !s.doc ? (
          <div className="ue:flex ue:justify-center ue:p-8 ue:text-subtle">
            <Loader2 className="ue:h-4 ue:w-4 ue:animate-spin" />
          </div>
        ) : (
          <div className="ue:flex ue:min-h-0 ue:flex-1 ue:flex-col ue:overflow-auto ue:lg:flex-row ue:lg:overflow-hidden">
            <section className="ue:relative ue:flex ue:min-h-[50vh] ue:min-w-0 ue:flex-col ue:lg:min-h-0 ue:lg:flex-1">
              <View
                doc={s.doc}
                onChange={apply}
                selected={s.selected}
                onSelect={s.select}
                onTry={onTry}
                scope={scope.path}
                onEnter={(p, st) => {
                  if (st.action !== 'call') return scope.enter(p, st)
                  const script = typeof st.script === 'string' ? st.script : ''
                  if (!script) return h().toast.error(t('先在检查器里填要调用的脚本'))
                  onOpenCall?.(script)
                }}
                onLeave={scope.leave}
                onScope={scope.to}
                history={{ undo: s.undo, redo: s.redo, canUndo: s.canUndo, canRedo: s.canRedo }}
                run={!run && !debug.flow.active && lastMarks ? lastMarks : undefined}
                missing={check.missing}
                bar={
                  <ViewBar
                    views={views}
                    view={view}
                    onView={setViewKept}
                    onTry={onTry && sel ? () => onTry(sel) : undefined}
                  />
                }
              />
            </section>
            <aside
              ref={asideRef}
              style={aside.style('60%')}
              className={`ue:relative ue:flex ue:min-h-0 ue:flex-col ue:border-t ue:border-line ue:lg:border-t-0 ue:lg:border-l ${PANE_FIXED}`}
            >
              {/* 拖动条要撑满整栏高：外层是 flex，拖动条的 self-stretch 才生效（以前是 block，拖动条高度是 0，拖不动） */}
              <div className="ue:absolute ue:inset-y-0 ue:left-0 ue:z-10 ue:hidden ue:lg:flex">
                <SplitHandle pane={aside} paneRef={asideRef} side="right" reserve={() => 480} />
              </div>
              <div className="ue:flex ue:shrink-0 ue:items-center ue:border-b ue:border-line ue:px-3 ue:py-2">
                <ui.Segmented
                  size="sm"
                  fill
                  label={t('右栏')}
                  value={side}
                  onChange={(v: string) => setSide(v as typeof side)}
                  options={[
                    { id: 'inspect', label: t('检查器') },
                    { id: 'step', label: t('这一步') },
                    { id: 'report', label: debug.flow.active ? t('运行中') : t('报告') },
                    { id: 'history', label: t('历史') },
                  ]}
                />
              </div>
              <div className="ue:min-h-0 ue:flex-1 ue:overflow-auto">
                {side !== 'inspect' ? (
                  <RunPanel
                    project={project}
                    doc={s.doc}
                    debug={debug}
                    onSelect={(p) => s.select([p])}
                    tab={side}
                    onTab={setSide}
                    onRerun={debug.run && !run ? () => debug.run?.() : undefined}
                    history={history}
                    open={reportReq ?? openRun}
                    disk={!live}
                    step={{ res: stepTry.res, busy: stepTry.busy, n: stepTab }}
                    onFix={onFix}
                  />
                ) : s.selected.length && cmdCtx ? (
                  <Inspector
                    doc={s.doc}
                    selected={s.selected}
                    onChange={apply}
                    ctx={cmdCtx}
                    onTry={onTry}
                    history={historyOf}
                    gtVersion={gtVersion}
                  />
                ) : (
                  <ScriptSettings doc={s.doc} onChange={(d) => apply(d)} />
                )}
              </div>
            </aside>
          </div>
        )}
      </div>
      {paletteHost &&
        s.doc &&
        createPortal(
          <PaletteGrid doc={s.doc} selected={s.selected} onChange={apply} onSelect={s.select} q={paletteQuery} />,
          paletteHost,
        )}
      {debug.pending && s.doc && (
        <RunParams
          doc={s.doc}
          scenario={scenario.relativePath}
          onRun={debug.confirmParams}
          onRunMatrix={debug.confirmMatrix}
          onCancel={debug.cancelParams}
        />
      )}
      {tidyHere.dialogs}
    </EditContext.Provider>
  )
}

/**
 * 顶栏里这个脚本上次运行的结果（全面审视 U4：以前浮在画布左上角挡节点），点了右栏切到报告看那次
 */
function LastRunChip({ run, onOpen }: { run: GtRunSummary; onOpen: () => void }) {
  const { cn } = h()
  const outcome = outcomeOfRun(run)
  return (
    <button
      type="button"
      onClick={onOpen}
      title={t('看这次的报告')}
      className={cn(
        'ue:flex ue:h-7 ue:shrink-0 ue:cursor-pointer ue:items-center ue:gap-1.5 ue:rounded-full ue:border ue:bg-card ue:px-2.5 ue:text-footnote ue:hover:bg-hover',
        outcome === 'passed' || outcome === 'cancelled' ? 'ue:border-line' : 'ue:border-danger/35',
      )}
    >
      <OutcomeIcon outcome={outcome} className="ue:h-3.5 ue:w-3.5" />
      <span className={cn(outcome === 'passed' ? 'ue:text-fg' : OUTCOME_TEXT[outcome])}>
        {outcome === 'passed'
          ? t('上次通过')
          : outcome === 'failed'
            ? t('上次失败')
            : t('上次：{what}', { what: OUTCOME_LABEL[outcome]() })}
      </span>
      {run.startedAtUtc && <span className="ue:text-subtle">{fmtTime(run.startedAtUtc)}</span>}
      <ChevronRight className="ue:h-3 ue:w-3 ue:text-subtle" />
    </button>
  )
}

/** 视图工具条（全面审视 U1）：视图切换 + 试选中的这一步，各视图放在自己的位置 */
function ViewBar({
  views,
  view,
  onView,
  onTry,
}: {
  views: ViewDef[]
  view: string
  onView: (id: string) => void
  onTry?: () => void
}) {
  const { ui } = h()
  return (
    <div className="ue:flex ue:items-center ue:gap-1.5">
      <ui.Segmented
        size="sm"
        label={t('视图')}
        value={view}
        onChange={onView}
        options={views.map((v) => ({ id: v.id, label: v.label(), icon: v.icon }))}
      />
      {onTry && (
        <ui.Button size="sm" variant="secondary" onClick={onTry} title={t('在游戏里只做选中的这一步')}>
          <PlayCircle className="ue:h-3.5 ue:w-3.5" />
          {t('试这一步')}
        </ui.Button>
      )}
    </div>
  )
}
