/**
 * 设计变了就推给页面（插件接口 7 的 ctx.pages.push）：页面收到 design:changed 再取一次设计。
 *
 * 以前页面只在自己认为「在跑」时每 1.2 秒拉一次，而发消息后页面立刻拉的那一次常常比服务端建作业早，
 * 拉到的是「没在跑」就再也不拉了，AI 改控件树时右边的树一直不动（2026-12-03 真实对话复盘）。
 * 改成服务端有变化就推：存盘、AI 改树（预览）立刻推；作业里只在内存里变的进度（出图张数、阶段）
 * 在作业跑着时比摘要，变了才推。同一个设计 100ms 内的多次变化合成一次
 */
export const DESIGN_CHANGED = 'design:changed'

type Push = (event: string, data: unknown) => number

export function designPusher(push: Push | undefined) {
  const timers = new Map<string, ReturnType<typeof setTimeout>>()
  const changed = (id: string) => {
    if (!push || timers.has(id)) return
    const timer = setTimeout(() => {
      timers.delete(id)
      push(DESIGN_CHANGED, { id })
    }, 100)
    timer.unref?.()
    timers.set(id, timer)
  }
  /**
   * 盯一个作业：跑着时每 300ms 比一次摘要（不含预览树，预览由 AI 改树时直接推），变了推；
   * 停了（做完、失败、被停）推最后一次就撒手
   */
  const watch = (id: string, signature: () => string, running: () => boolean) => {
    if (!push) return
    changed(id)
    let last = signature()
    const timer = setInterval(() => {
      const sig = signature()
      if (sig !== last) {
        last = sig
        changed(id)
      }
      if (!running()) {
        clearInterval(timer)
        changed(id)
      }
    }, 300)
    timer.unref?.()
  }
  return { changed, watch }
}
