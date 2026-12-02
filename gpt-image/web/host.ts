import type { WebHost } from '../../sdk/web.ts'

/**
 * 面板交来的宿主（activate 时设一次）：插件接口、推送事件从这里拿；界面组件直接用面板开放的共用组件。
 */
let current: WebHost | undefined

export function setHost(x: WebHost) {
  current = x
}

export function h(): WebHost {
  if (!current) throw new Error('GPT 生图插件还没有激活')
  return current
}
