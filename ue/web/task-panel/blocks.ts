import {
  Camera,
  FlaskConical,
  Gauge,
  History,
  ListChecks,
  MousePointerClick,
  ScrollText,
  Star,
  type LucideIcon,
} from 'lucide-react'
import type { ComponentType } from 'react'
import { t } from '../host.ts'
import { ConversationBlock } from './blocks/Conversation.tsx'
import { LogsBlock } from './blocks/Logs.tsx'
import { AttentionBlock, FavoritesBlock, ReadoutsBlock, SelectionBlock, TestsBlock } from './blocks/simple.tsx'
import { ViewportBlock } from './blocks/Viewport.tsx'

export interface BlockProps {
  open: boolean
  onToggle: () => void
}

/**
 * 对话右栏「UE」页签的块注册表（设计稿 designs/对话右栏UE面板-设计稿.md，方案 A）：右栏和设置页「对话右栏」都按这张表画，
 * 加一块只加一条。顶上的目标和运行控制固定不在表里。
 * open：刚装好时展开还是折起；on：默认显不显示；fold false 的块不折叠（读数）
 */
export interface TaskBlockDef {
  id: string
  icon: LucideIcon
  title: () => string
  desc: () => string
  open: boolean
  on?: boolean
  fold?: false
  /** 宽栏两列时这块占满一行（内容横向长的：时间线、日志） */
  wide?: boolean
  Block: ComponentType<BlockProps>
}

export const TASK_BLOCKS: readonly TaskBlockDef[] = [
  {
    id: 'readouts',
    icon: Gauge,
    title: () => t('读数'),
    desc: () => t('帧时间、本次日志、没保存的资源、最近一次测试'),
    open: true,
    fold: false,
    wide: true,
    Block: ReadoutsBlock,
  },
  {
    id: 'attention',
    icon: ListChecks,
    title: () => t('需要你处理'),
    desc: () => t('和概览页同一份：崩溃、没保存、还在生效的修改、失败的测试、可升级（没有时不占地方）'),
    open: true,
    Block: AttentionBlock,
  },
  {
    id: 'conversation',
    icon: History,
    title: () => t('这个对话'),
    desc: () => t('Agent 在这个对话里做的修改、跑的测试、执行的 GM 和命令；修改可以撤回'),
    open: true,
    Block: ConversationBlock,
  },
  {
    id: 'selection',
    icon: MousePointerClick,
    title: () => t('编辑器里选中'),
    desc: () => t('Actor、资源、蓝图节点；可以带进对话'),
    open: true,
    Block: SelectionBlock,
  },
  {
    id: 'logs',
    icon: ScrollText,
    title: () => t('最近日志'),
    desc: () => t('错误 / 警告 / 全部，高度可以拖'),
    open: false,
    wide: true,
    Block: LogsBlock,
  },
  {
    id: 'favorites',
    icon: Star,
    title: () => t('常用'),
    desc: () => t('GM 页「常用」里的宏和 GM，一键执行'),
    open: false,
    Block: FavoritesBlock,
  },
  {
    id: 'viewport',
    icon: Camera,
    title: () => t('视口'),
    desc: () => t('截一张当前目标的视口'),
    open: false,
    Block: ViewportBlock,
  },
  {
    id: 'tests',
    icon: FlaskConical,
    title: () => t('测试运行'),
    desc: () => t('这个项目最近的 GameTest 运行（不限这个对话）'),
    open: false,
    on: false,
    Block: TestsBlock,
  },
]
