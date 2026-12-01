import { ListChecks } from 'lucide-react'
import { useRef } from 'react'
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
import { Card, PageHead } from '../../ui.tsx'
import { RunBar } from '../RunBar.tsx'
import { Extensions, SelectionSlot } from './Extensions.tsx'
import { Favorites } from './Favorites.tsx'
import { Instances } from './Instances.tsx'
import { AttentionRow } from './parts.tsx'
import { Readouts, UndoAllConfirm } from './Readouts.tsx'
import { useOverviewData } from './use-overview-data.ts'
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
  const { ui, cn } = h()
  // 两栏的尺寸记在本机：右栏宽度、左栏「需要你处理」的高度
  const sidePane = usePane('overview-side', '36%', 320)
  const attPane = usePaneHeight('overview-attention', '15rem', 96)
  const sideRef = useRef<HTMLDivElement>(null)
  const attRef = useRef<HTMLElement>(null)
  const instRef = useRef<HTMLDivElement>(null)
  const chat = useToChat()
  const d = useOverviewData({ project, state, badges, go, reloadBadges }, chat.available ? chat.send : undefined)
  const { busy, hist, ext, upgrades, items, live, lastRun } = d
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
        <Readouts show={['procs', 'dirty', 'logs', 'frame']} live={live} badges={badges} lastRun={lastRun} go={go} />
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
              onUndo={d.undoOne}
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
      <UndoAllConfirm
        open={d.confirmAll}
        count={badges?.undoable ?? 0}
        onOk={() => void d.undoAll()}
        onCancel={() => d.setConfirmAll(false)}
      />
    </div>
  )
}
