import type { ComponentType } from 'react'
import type { PluginView } from './model.ts'

/**
 * 插件卡片底栏上某个插件专有的按钮（GameTest 的「自测」……）：一个插件一个文件，按插件名登记，
 * 卡片区（CardsSection）只在装好了的插件上画。加新的：写一个组件、在 card-tools-all.ts 登记一行
 */
export interface CardToolProps {
  view: PluginView
  /** 编辑器连着（要跑东西的按钮没连着时置灰） */
  live: boolean
}

const tools = new Map<string, ComponentType<CardToolProps>[]>()

export function registerCardTool(plugin: string, Tool: ComponentType<CardToolProps>) {
  const list = tools.get(plugin) ?? []
  if (!list.includes(Tool)) list.push(Tool)
  tools.set(plugin, list)
}

export const cardToolsOf = (plugin: string) => tools.get(plugin) ?? []
