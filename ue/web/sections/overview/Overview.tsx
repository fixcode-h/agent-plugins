import { Activity, Cpu, FileText, ListChecks, Save } from 'lucide-react'
import { useRef, useState } from 'react'
import type { HistoryItem } from '../../../server/types.ts'
import { op, pget, ppost, useAction, useLoad } from '../../api.ts'
import { useToChat } from '../../chat.tsx'
import { useUe } from '../../ctx.tsx'
import { h, t } from '../../host.ts'
import {
  PANE_FIXED,
  PANE_FIXED_H,
  STACK,
  SplitHandle,
  usePane,
  usePaneHeight,
} from '@panel/web/src/components/ui/split-pane'
import { Card, Confirm, PageHead, fmtTime, kindLabel } from '../../ui.tsx'
import { RunBar } from '../RunBar.tsx'
import type { GtRunSummary } from '../uekit/gt-run/types.ts'
import { attentionItems } from './attention.ts'
import { upgradesOf, useExtStatus } from './ext-data.ts'
import { Extensions, SelectionSlot } from './Extensions.tsx'
import { Favorites } from './Favorites.tsx'
import { Instances } from './Instances.tsx'
import { AttentionRow, Readout } from './parts.tsx'
import { Timeline } from './Timeline.tsx'
import { Skeleton } from '../perf/parts.tsx'
import { VsDebugCard } from '../../vs-debug/VsDebugCard.tsx'
import { TargetChips } from '../../nav/TargetChips.tsx'

/**
 * 概览（设计稿 designs/UE插件优化与扩展-设计稿.md 三.1，效果图 1）：四个读数，下面左右两栏：
 * 左栏「需要你处理」（按紧急程度，每条一个主动作）、「最近发生的」时间线、实例；右栏 VS 调试、编辑器选中、扩展、常用。
 * 崩溃、帧时间、最近的错误跟着左栏徽标的同一个请求来（UePage 在概览页加 overview=1），不另起轮询；
 * 扩展和测试结果打开页面时取一次
 */
export function Overview() {
  const { project, state, go, badges, reloadBadges, switcher } = useUe()
  const { toast, ui, cn } = h()
  // 两栏的尺寸记在本机：右栏宽度、左栏「需要你处理」的高度
  const sidePane = usePane('overview-side', '36%', 320)
  const attPane = usePaneHeight('overview-attention', '15rem', 96)
  const sideRef = useRef<HTMLDivElement>(null)
  const attRef = useRef<HTMLElement>(null)
  const instRef = useRef<HTMLDivElement>(null)
  const { busy, run } = useAction()
  const chat = useToChat()
  const hist = useLoad(() => pget<{ items: HistoryItem[] }>(project.id, 'history'), [project.id], 5000)
  const ext = useExtStatus(project.id)
  const live = (state?.instances ?? []).filter((i) => i.kind !== 'background')
  const gtLoaded = live.some((i) => i.online && i.extensions?.some((x) => x.name === 'GameTest'))
  const gtInstalled = !!state?.extensions?.some((x) => x.name === 'GameTest')
  // 最近一次测试：编辑器没加载 GameTest（没开、正忙）时由面板读产物目录里的报告，UE 没运行也看得到
  const runs = useLoad(
    () =>
      gtInstalled || gtLoaded
        ? op<{ runs: GtRunSummary[] }>(project.id, 'gt.runs', gtLoaded ? {} : { disk: true }).then((r) => r.runs ?? [])
        : Promise.resolve([] as GtRunSummary[]),
    [project.id, gtLoaded, gtInstalled],
  )
  const [confirmAll, setConfirmAll] = useState(false)
  const reloadAll = () => {
    void hist.reload()
    reloadBadges()
  }
  const undoAll = () =>
    run('undo-all', async () => {
      setConfirmAll(false)
      const r = await ppost<{ done: number; failed: { summary: string; error: string }[] }>(project.id, 'undo/all')
      if (r.failed.length)
        toast.error(
          t('撤回了 {n} 处，{m} 处没撤回：{why}', {
            n: r.done,
            m: r.failed.length,
            why: r.failed.map((f) => `${f.summary}（${f.error}）`).join('；'),
          }),
        )
      else toast.success(t('撤回了 {n} 处修改', { n: r.done }))
      reloadAll()
    })
  const undoOne = (it: HistoryItem) => void run(it.id, () => ppost(project.id, 'undo', { id: it.id }).then(reloadAll))

  const upgrades = upgradesOf(state, ext.data?.items)
  // 最近一次测试：gt.runs 新的在前还是在后不确定，按开始时间挑
  const lastRun = [...(runs.data ?? [])].sort((a, b) =>
    String(b.startedAtUtc ?? '').localeCompare(String(a.startedAtUtc ?? '')),
  )[0]
  const items = attentionItems({
    state,
    badges,
    extra: badges?.overview,
    lastRun,
    upgrades,
    go,
    toChat: chat.available ? chat.send : undefined,
    undoAll: () => setConfirmAll(true),
    fmt: fmtTime,
  })

  const errors = badges?.errors
  const frame = badges?.overview?.frame
  const pie = live.flatMap((i) => i.worlds).filter((w) => w.type === 'PIE').length
  const kinds = [...new Set(live.map((i) => kindLabel(i.kind)))]

  return (
    <div className="ue:flex ue:min-h-0 ue:flex-1 ue:flex-col">
      <PageHead title={t('概览')} desc={project.uproject}>
        <RunBar />
      </PageHead>
      {/* 图标轨布局里目标卡在这里（用户 2026-11-18 定：二级面板不放项目卡和目标卡）；旧面板的左栏自己带目标卡 */}
      {ui.SectionRail && (
        <div className="ue:flex ue:flex-wrap ue:items-center ue:gap-3 ue:border-b ue:border-line ue:px-6 ue:py-2.5">
          {switcher && <div className="ue:w-64 ue:max-w-full">{switcher}</div>}
          <TargetChips bar />
        </div>
      )}
      <div className={STACK}>
        <div className="ue:grid ue:gap-px ue:bg-line ue:sm:grid-cols-2 ue:xl:grid-cols-4">
          <Readout
            icon={Cpu}
            title={t('运行中的进程')}
            value={live.length}
            unit={live.length ? kinds.join(' · ') : t('UE 没在运行')}
            desc={pie ? t('PIE 世界 {n} 个', { n: pie }) : undefined}
          />
          <Readout
            icon={Save}
            title={t('改了没保存')}
            value={badges?.dirty ?? 0}
            unit={t('个资源')}
            tone={badges?.dirty ? 'warn' : 'muted'}
            onClick={() => go('assets')}
          />
          <Readout
            icon={FileText}
            title={t('本次日志')}
            value={errors ?? '—'}
            unit={errors !== undefined ? t('个错误 · {w} 个警告', { w: badges?.warnings ?? 0 }) : undefined}
            desc={live.length ? undefined : t('UE 没在运行，点这里看上次的日志')}
            tone={errors ? 'danger' : 'muted'}
            onClick={() => go('logs', errors ? 'error' : '')}
          />
          <Readout
            icon={Activity}
            title={t('帧时间')}
            value={frame ? frame.frame.toFixed(1) : '—'}
            unit={frame ? `ms · Game ${frame.game.toFixed(1)} · GPU ${frame.gpu.toFixed(1)}` : undefined}
            desc={frame ? undefined : live.length ? t('取样中…') : t('UE 没在运行')}
            tone={frame && frame.frame > 33.4 ? 'warn' : 'muted'}
            onClick={() => go('perf')}
          />
        </div>

        {/*
          用户 2026-11-21：整页分成左右两栏。左栏「需要你处理」「最近发生的」「实例」，右栏 VS 调试、编辑器选中、扩展、常用；
          宽屏时两栏占满剩下的高度、各自在里面滚，数据隔几秒刷一次条数变了也不让整页跳（用户 2026-11-18）。
          左右分界和「需要你处理」的高度都能拖、记在本机（面板 split-pane），双击恢复默认；窄屏上下排、整页滚
        */}
        <div className="ue:flex ue:shrink-0 ue:flex-col ue:divide-y ue:divide-line ue:lg:min-h-[36rem] ue:lg:flex-1 ue:lg:flex-row ue:lg:divide-y-0">
          <div className="ue:flex ue:min-w-0 ue:flex-col ue:lg:min-h-0 ue:lg:flex-1">
            <Card
              ref={attRef}
              className={cn('ue:h-60 ue:border-b ue:border-line ue:lg:border-b-0', PANE_FIXED_H)}
              style={attPane.style('calc(100% - 20rem)')}
              bodyClass="ue:overflow-auto"
              title={
                <>
                  <ListChecks className="ue:h-4 ue:w-4" /> {t('需要你处理')}
                </>
              }
              aside={items.length ? t('按紧急程度排') : undefined}
            >
              {!badges ? (
                <Skeleton rows={3} />
              ) : items.length ? (
                <ul className="ue:flex ue:flex-col ue:divide-y ue:divide-line">
                  {items.map((it) => (
                    <AttentionRow key={it.key} item={it} disabled={!!busy} />
                  ))}
                </ul>
              ) : (
                <p className="ue:px-4 ue:py-6 ue:text-center ue:text-footnote ue:text-subtle">
                  {t('一切正常：没有崩溃、没保存的资源和要升级的插件')}
                </p>
              )}
            </Card>
            {/* 拖动条留给「最近发生的」至少 10rem，再加上实例那一块的高度 */}
            <SplitHandle
              pane={attPane}
              paneRef={attRef}
              reserve={() => 160 + (instRef.current?.getBoundingClientRect().height ?? 0)}
            />
            <Timeline
              className="ue:lg:min-h-40 ue:lg:flex-1"
              history={hist.data?.items}
              busy={!!busy}
              onUndo={undoOne}
            />
            <div ref={instRef} className="ue:shrink-0 ue:border-t ue:border-line">
              <Instances />
            </div>
          </div>
          <SplitHandle pane={sidePane} paneRef={sideRef} side="right" reserve={() => 480} />
          <div
            ref={sideRef}
            style={sidePane.style('calc(100% - 480px)')}
            className={cn(
              'ue:flex ue:flex-col ue:gap-px ue:bg-line ue:*:shrink-0 ue:lg:min-h-0 ue:lg:overflow-auto',
              PANE_FIXED,
            )}
          >
            {/* VS 调试放最上面：和页头「启动编辑器 / PIE」一样是「怎么把 UE 跑起来」的控制 */}
            <VsDebugCard />
            <SelectionSlot />
            <Extensions exts={ext.data?.items} upgrades={upgrades} />
            <Favorites />
            <div className="ue:flex-1 ue:bg-card" />
          </div>
        </div>
      </div>
      {chat.dialog}
      <Confirm
        open={confirmAll}
        title={t('全部撤回')}
        okText={t('全部撤回')}
        danger
        onOk={() => void undoAll()}
        onCancel={() => setConfirmAll(false)}
      >
        {t(
          '把还在生效的 {n} 处运行时修改按从新到旧撤回到改之前的值。资源的修改不在这里，用「资源」页的「放弃改动」。',
          {
            n: badges?.undoable ?? 0,
          },
        )}
      </Confirm>
    </div>
  )
}
