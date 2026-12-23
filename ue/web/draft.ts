/**
 * 表单草稿跟上新读到的一份：没改过的字段换成新的，正在改的留着。
 * 数据是推送、断线重连后补取来的（不是用户要求重读的），整份换掉会把打了一半的字冲掉。
 * base 是草稿最初照着填的那一份
 */
export function rebaseDraft<T extends object>(draft: T, base: T, next: T): T {
  const out = { ...next }
  for (const k of Object.keys(draft) as (keyof T)[])
    if (JSON.stringify(draft[k]) !== JSON.stringify(base[k])) out[k] = draft[k]
  return out
}
